"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const obsidian_1 = require("obsidian");

const DEFAULT_SETTINGS = {
    autoArchiveInterval: 1,
    daysAfterCompletion: 7,
    targetPath: '99-Archived/tasks/tasks.md'
};

class TaskArchivePlugin extends obsidian_1.Plugin {
    settings = DEFAULT_SETTINGS;

    async onload() {
        await this.loadSettings();
        this.addCommand({
            id: 'manual-archive',
            name: 'Archive completed tasks (manual)',
            callback: async () => {
                await this.archiveTasks(false);
            }
        });
        this.addSettingTab(new TaskArchiveSettingTab(this.app, this));
        this.app.workspace.onLayoutReady(() => {
            this.maybeAutoArchive();
        });
    }

    async loadSettings() {
        this.settings = Object.assign(Object.assign({}, DEFAULT_SETTINGS), await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    async archiveTasks(isAuto) {
        const tasks = await this.scanCompletedTasks();
        if (tasks.length === 0) {
            console.log('No tasks to archive');
            new obsidian_1.Notice('没有需要归档的任务');
            return;
        }
        console.log(`Found ${tasks.length} tasks to archive`);
        let successCount = 0;
        let failCount = 0;
        for (const task of tasks) {
            try {
                const removed = await this.removeTaskFromSource(task);
                if (removed) {
                    await this.writeToArchive(task);
                    successCount++;
                }
                else {
                    failCount++;
                    console.error(`Failed to remove task from source: ${task.sourceFile}`);
                }
            }
            catch (error) {
                failCount++;
                console.error(`Error archiving task:`, error);
            }
        }
        console.log(`Archive complete: ${successCount} succeeded, ${failCount} failed`);
        if (successCount > 0) {
            new obsidian_1.Notice(`✅ 已归档 ${successCount} 个任务`);
        }
        else {
            new obsidian_1.Notice(`归档完成，0 个任务`);
        }
        try {
            await this.saveData({ lastRun: new Date().toISOString() });
        }
        catch (error) {
            console.error('Failed to save lastRun:', error);
        }
    }

    async maybeAutoArchive() {
        const data = await this.loadData();
        const lastRun = data?.lastRun ? new Date(data.lastRun) : null;
        const intervalMs = this.settings.autoArchiveInterval * 24 * 60 * 60 * 1000;
        const intervalAgo = new Date(Date.now() - intervalMs);
        if (!lastRun || lastRun < intervalAgo) {
            console.log('Auto-archiving tasks...');
            await this.archiveTasks(true);
        }
        else {
            console.log(`Last archive was at ${lastRun.toISOString()}, skipping auto-archive`);
        }
    }

    async writeToArchive(task) {
        if (!task || !task.content || !task.sourceFile) {
            console.error('Invalid task: missing required fields');
            return;
        }
        const safeSourceFile = task.sourceFile.replace(/\.\.\//g, '');
        const archiveFile = this.settings.targetPath;
        const archiveDir = archiveFile.substring(0, archiveFile.lastIndexOf('/'));
        try {
            const dirExists = await this.app.vault.adapter.exists(archiveDir);
            if (!dirExists) {
                await this.app.vault.adapter.mkdir(archiveDir);
            }
            const completedDate = task.completedDate;
            const year = completedDate.substring(0, 4);
            const yearMonth = completedDate.substring(0, 7);
            const today = new Date().toISOString().split('T')[0];
            const taskLine = `- [x] ${task.content} | 归档于: ${today} | 源文件: [[${safeSourceFile}]]`;
            let content = '';
            let fileExists = false;
            try {
                content = await this.app.vault.adapter.read(archiveFile);
                fileExists = true;
            }
            catch {
                content = '# 归档任务\n\n';
            }
            const yearHeader = `## ${year}`;
            const monthHeader = `### ${yearMonth}`;
            if (!content.includes(yearHeader)) {
                content += `${yearHeader}\n\n`;
            }
            if (!content.includes(monthHeader)) {
                const yearHeaderMatch = content.match(new RegExp(`${yearHeader}\\n*`));
                if (yearHeaderMatch) {
                    const insertPos = yearHeaderMatch.index + yearHeaderMatch[0].length;
                    content = content.slice(0, insertPos) + `${monthHeader}\n\n` + content.slice(insertPos);
                }
            }
            const monthHeaderIndex = content.indexOf(monthHeader);
            if (monthHeaderIndex !== -1) {
                let insertPos = content.indexOf('\n', monthHeaderIndex);
                if (insertPos === -1)
                    insertPos = content.length;
                const nextHeaderMatch = content.slice(insertPos).match(/\n##? /);
                let monthEndPos = content.length;
                if (nextHeaderMatch) {
                    monthEndPos = insertPos + nextHeaderMatch.index;
                }
                const monthContentStart = insertPos + 1;
                content = content.slice(0, monthContentStart) + taskLine + '\n' + content.slice(monthContentStart);
            }
            else {
                content += `${monthHeader}\n${taskLine}\n\n`;
            }
            await this.app.vault.adapter.write(archiveFile, content);
        }
        catch (error) {
            console.error('Error writing to archive:', error);
        }
    }

    async removeTaskFromSource(task) {
        if (!task || !task.sourceFile || typeof task.lineNumber !== 'number') {
            console.error('Invalid task: missing required fields');
            return false;
        }
        try {
            const file = this.app.vault.getAbstractFileByPath(task.sourceFile);
            if (!file || !(file instanceof obsidian_1.TFile)) {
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
        }
        catch (error) {
            console.error('Error removing task from source:', error);
            return false;
        }
    }

    async scanCompletedTasks() {
        const daysAfterCompletion = this.settings.daysAfterCompletion;
        const cutoffDate = new Date(Date.now() - (daysAfterCompletion * 24 * 60 * 60 * 1000));
        const cutoffDateStr = cutoffDate.toISOString().split('T')[0];
        const markdownFiles = this.app.vault.getMarkdownFiles();
        const completedTasks = [];
        const taskRegex = /^-\s+\[x\]\s+(.+)$/;
        for (const file of markdownFiles) {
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
            }
            catch (error) {
                console.error(`Error reading ${file.path}:`, error);
                continue;
            }
        }
        completedTasks.sort((a, b) => b.completedDate.localeCompare(a.completedDate));
        return completedTasks;
    }
}

class TaskArchiveSettingTab extends obsidian_1.SettingTab {
    plugin;

    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'Task Archive 设置' });
        new obsidian_1.Setting(containerEl)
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
        new obsidian_1.Setting(containerEl)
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
        new obsidian_1.Setting(containerEl)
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

module.exports = TaskArchivePlugin;
