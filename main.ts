import { Plugin, TFile, Notice, SettingTab, Setting } from 'obsidian';

export interface CompletedTask {
  content: string;        // 任务内容
  sourceFile: string;    // 源文件路径
  completedDate: string; // 完成日期 YYYY-MM-DD
  lineNumber: number;    // 行号
}

export interface TaskArchiveSettings {
  autoArchiveInterval: number;  // 自动归档间隔（天）
  daysAfterCompletion: number; // 任务完成后多少天归档
  targetPath: string;          // 归档目标文件路径
}

const DEFAULT_SETTINGS: TaskArchiveSettings = {
  autoArchiveInterval: 1,      // 默认每天执行
  daysAfterCompletion: 7,       // 默认7天后归档
  targetPath: '99-Archived/tasks/tasks.md'
};

export default class TaskArchivePlugin extends Plugin {
  settings: TaskArchiveSettings = DEFAULT_SETTINGS;

  async onload() {
    // 加载设置
    await this.loadSettings();

    // 注册命令
    this.addCommand({
      id: 'manual-archive',
      name: 'Archive completed tasks (manual)',
      callback: async () => {
        await this.archiveTasks(false);
      }
    });

    // 添加设置页面
    this.addSettingTab(new TaskArchiveSettingTab(this.app, this));

    // 启动时自动执行
    this.app.workspace.onLayoutReady(() => {
      this.maybeAutoArchive();
    });
  }

  async loadSettings() {
    this.settings = { ...DEFAULT_SETTINGS, ...await this.loadData() };
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async archiveTasks(isAuto: boolean): Promise<void> {
    // 1. 扫描已完成任务
    const tasks = await this.scanCompletedTasks();

    if (tasks.length === 0) {
      console.log('No tasks to archive');
      new Notice('没有需要归档的任务');
      return;
    }

    console.log(`Found ${tasks.length} tasks to archive`);

    // 2. 记录成功归档的任务数
    let successCount = 0;
    let failCount = 0;

    for (const task of tasks) {
      try {
        // 先删除源文件，再写入归档（如果删除失败，不写入归档）
        const removed = await this.removeTaskFromSource(task);
        if (removed) {
          await this.writeToArchive(task);
          successCount++;
        } else {
          failCount++;
          console.error(`Failed to remove task from source: ${task.sourceFile}`);
        }
      } catch (error) {
        failCount++;
        console.error(`Error archiving task:`, error);
      }
    }

    console.log(`Archive complete: ${successCount} succeeded, ${failCount} failed`);

    // 3. Toast 通知结果
    if (successCount > 0) {
      new Notice(`✅ 已归档 ${successCount} 个任务`);
    } else {
      new Notice(`归档完成，0 个任务`);
    }

    // 4. 保存最后运行时间
    try {
      await this.saveData({ lastRun: new Date().toISOString() });
    } catch (error) {
      console.error('Failed to save lastRun:', error);
    }
  }

  async maybeAutoArchive(): Promise<void> {
    const data = await this.loadData();
    const lastRun = data?.lastRun ? new Date(data.lastRun) : null;
    const intervalMs = this.settings.autoArchiveInterval * 24 * 60 * 60 * 1000;
    const intervalAgo = new Date(Date.now() - intervalMs);

    if (!lastRun || lastRun < intervalAgo) {
      console.log('Auto-archiving tasks...');
      await this.archiveTasks(true);
    } else {
      console.log(`Last archive was at ${lastRun.toISOString()}, skipping auto-archive`);
    }
  }

  async writeToArchive(task: CompletedTask): Promise<void> {
    if (!task || !task.content || !task.sourceFile) {
      console.error('Invalid task: missing required fields');
      return;
    }

    const safeSourceFile = task.sourceFile.replace(/\.\.\//g, '');
    const archiveFile = this.settings.targetPath;
    const archiveDir = archiveFile.substring(0, archiveFile.lastIndexOf('/'));

    try {
      // 1. 确保目录存在
      const dirExists = await this.app.vault.adapter.exists(archiveDir);
      if (!dirExists) {
        await this.app.vault.adapter.mkdir(archiveDir);
      }

      // 2. 解析任务完成日期
      const completedDate = task.completedDate; // YYYY-MM-DD
      const year = completedDate.substring(0, 4); // YYYY
      const yearMonth = completedDate.substring(0, 7); // YYYY-MM
      const today = new Date().toISOString().split('T')[0];

      // 3. 构建任务行
      const taskLine = `- [x] ${task.content} | 归档于: ${today} | 源文件: [[${safeSourceFile}]]`;

      // 4. 读取或创建归档文件
      let content = '';
      let fileExists = false;
      try {
        content = await this.app.vault.adapter.read(archiveFile);
        fileExists = true;
      } catch {
        content = '# 归档任务\n\n';
      }

      // 5. 查找或创建年份和月份标题
      const yearHeader = `## ${year}`;
      const monthHeader = `### ${yearMonth}`;

      // 检查年份标题是否存在
      if (!content.includes(yearHeader)) {
        content += `${yearHeader}\n\n`;
      }

      // 检查月份标题是否存在
      if (!content.includes(monthHeader)) {
        // 在年份标题后插入月份标题
        const yearHeaderMatch = content.match(new RegExp(`${yearHeader}\\n*`));
        if (yearHeaderMatch) {
          const insertPos = yearHeaderMatch.index + yearHeaderMatch[0].length;
          content = content.slice(0, insertPos) + `${monthHeader}\n\n` + content.slice(insertPos);
        }
      }

      // 6. 找到月份标题位置，在该月份下插入任务（保持倒序）
      const monthHeaderIndex = content.indexOf(monthHeader);
      if (monthHeaderIndex !== -1) {
        // 找到月份标题后的第一个换行
        let insertPos = content.indexOf('\n', monthHeaderIndex);
        if (insertPos === -1) insertPos = content.length;

        // 查找下一个 ## 或 ### 标题的位置（月份结束）
        const nextHeaderMatch = content.slice(insertPos).match(/\n##? /);
        let monthEndPos = content.length;
        if (nextHeaderMatch) {
          monthEndPos = insertPos + nextHeaderMatch.index;
        }

        // 在月份内容开头插入任务
        const monthContentStart = insertPos + 1;
        content = content.slice(0, monthContentStart) + taskLine + '\n' + content.slice(monthContentStart);
      } else {
        // 如果没找到月份标题（在年份末尾添加）
        content += `${monthHeader}\n${taskLine}\n\n`;
      }

      await this.app.vault.adapter.write(archiveFile, content);

    } catch (error) {
      console.error('Error writing to archive:', error);
    }
  }

  async removeTaskFromSource(task: CompletedTask): Promise<boolean> {
    if (!task || !task.sourceFile || typeof task.lineNumber !== 'number') {
      console.error('Invalid task: missing required fields');
      return false;
    }

    try {
      const file = this.app.vault.getAbstractFileByPath(task.sourceFile);
      if (!file || !(file instanceof TFile)) {
        console.error(`Source file not found or is not a file: ${task.sourceFile}`);
        return false;
      }

      const content = await this.app.vault.read(file);
      const lines = content.split('\n');

      if (task.lineNumber < 1 || task.lineNumber > lines.length) {
        console.error(`Invalid line number: ${task.lineNumber}, file has ${lines.length} lines`);
        return false;
      }
      lines.splice(task.lineNumber - 1, 1);

      await this.app.vault.modify(file, lines.join('\n'));
      return true;
    } catch (error) {
      console.error('Error removing task from source:', error);
      return false;
    }
  }

  async scanCompletedTasks(): Promise<CompletedTask[]> {
    const daysAfterCompletion = this.settings.daysAfterCompletion;
    const cutoffDate = new Date(Date.now() - (daysAfterCompletion * 24 * 60 * 60 * 1000));
    const cutoffDateStr = cutoffDate.toISOString().split('T')[0];

    const markdownFiles = this.app.vault.getMarkdownFiles();
    const completedTasks: CompletedTask[] = [];
    const taskRegex = /^-\s+\[x\]\s+(.+)$/;

    for (const file of markdownFiles) {
      // 跳过归档目录和目标文件
      const targetDir = this.settings.targetPath.substring(0, this.settings.targetPath.lastIndexOf('/'));
      if (file.path.includes(targetDir) || file.path === this.settings.targetPath) {
        continue;
      }

      try {
        const content = await this.app.vault.read(file);
        const lines = content.split('\n');

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const match = line.match(taskRegex);

          if (match) {
            const taskContent = match[1].trim();

            const dateRegex = /(✅|📅)\s*(\d{4}-\d{2}-\d{2})/;
            const dateMatch = line.match(dateRegex);

            if (!dateMatch) {
              continue;
            }

            const completedDate = dateMatch[2];

            if (completedDate <= cutoffDateStr) {
              completedTasks.push({
                content: taskContent,
                sourceFile: file.path,
                completedDate: completedDate,
                lineNumber: i + 1
              });
            }
          }
        }
      } catch (error) {
        console.error(`Error reading ${file.path}:`, error);
        continue;
      }
    }

    // 按完成日期倒序排列
    completedTasks.sort((a, b) => b.completedDate.localeCompare(a.completedDate));

    return completedTasks;
  }
}

// 设置页面
class TaskArchiveSettingTab extends SettingTab {
  plugin: TaskArchivePlugin;

  constructor(app: any, plugin: TaskArchivePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Task Archive 设置' });

    // 自动归档间隔
    new Setting(containerEl)
      .setName('自动归档间隔（天）')
      .setDesc('自动执行归档的频率。每隔 N 天执行一次。')
      .addText(text => text
        .setPlaceholder('1')
        .setValue(String(this.plugin.settings.autoArchiveInterval))
        .onChange(async (value) => {
          const num = parseInt(value);
          if (!isNaN(num) && num > 0) {
            this.plugin.settings.autoArchiveInterval = num;
            await this.plugin.saveSettings();
          }
        }));

    // 完成后多少天归档
    new Setting(containerEl)
      .setName('完成后归档天数')
      .setDesc('任务完成后多少天才进行归档。')
      .addText(text => text
        .setPlaceholder('7')
        .setValue(String(this.plugin.settings.daysAfterCompletion))
        .onChange(async (value) => {
          const num = parseInt(value);
          if (!isNaN(num) && num > 0) {
            this.plugin.settings.daysAfterCompletion = num;
            await this.plugin.saveSettings();
          }
        }));

    // 归档目标路径
    new Setting(containerEl)
      .setName('归档目标文件')
      .setDesc('归档任务的目标文件路径，例如：99-Archived/tasks/tasks.md')
      .addText(text => text
        .setPlaceholder('99-Archived/tasks/tasks.md')
        .setValue(this.plugin.settings.targetPath)
        .onChange(async (value) => {
          if (value && value.endsWith('.md')) {
            this.plugin.settings.targetPath = value;
            await this.plugin.saveSettings();
          }
        }));
  }
}
