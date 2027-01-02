// 顺序只决定并行任务的提示优先级。任务结束（包括回退）后该项才移出。
export const startupTasks = {
  settings: '正在读取首选项…',
  shortcuts: '正在加载快捷键…',
  layout: '正在恢复面板布局…',
  palette: '正在加载调色板…',
  recovery: '正在检查未保存的画布…',
  templates: '正在加载地形模板…',
};

export type StartupTask = keyof typeof startupTasks;

export function finishTask(pending: StartupTask[], task: StartupTask) {
  return pending.includes(task) ? pending.filter(item => item !== task) : pending;
}

export function startupProgress(pending: StartupTask[]) {
  return { remaining: pending.length, status: startupTasks[pending[0]] ?? '工作区已就绪' };
}
