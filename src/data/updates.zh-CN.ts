import type { UpdateDownloadResult, UpdateInstallResult } from '../types/updates';

export const sourceNames = { github: 'GitHub', tencent: '腾讯源' } as const;

export const UPDATE_DOWNLOAD_MESSAGES: Record<UpdateDownloadResult, string> = {
  downloaded: '更新已下载并通过校验。',
  cancelled: '已取消下载。',
  busy: '已有更新正在下载。',
  'check-again': '可用更新已变化，请重新检查后再下载。',
  failed: '下载或校验失败，请重试或打开官方下载页面。',
};

export const UPDATE_INSTALL_MESSAGES: Record<UpdateInstallResult, string> = {
  'check-again': '可用更新已变化，请重新检查更新。',
  closing: '正在完成退出，随后将打开安装向导。',
  cancelled: '已取消安装。',
  busy: '正在处理另一次更新操作。',
  'in-use': '另一个 Windows 会话正在使用页隐，请稍后再安装。',
  manual: '请打开安装文件或在浏览器中下载安装包。',
  failed: '无法验证或准备安装，请重新检查更新或在浏览器中下载。',
};

export const updatesText = {
  log: '更新日志',
  empty: '此版本暂无已发行更新日志。',
  beta: 'v1.2.1（历史测试版 beta.3）',
  unknown: '未知',
  loading: '加载中…',
  current: '当前版本',
  checking: '检查中…',
  check: '检查更新',
  cancel: '取消下载',
  download: '下载更新',
  install: '安装更新',
  reveal: '显示安装文件',
  preparing: '正在准备下载…',
  progress: '更新下载进度',
  instructions: '打开安装文件，手动完成安装。',
  notes: '版本说明',
  ok: '知道了',
  reminder: '新版本提醒',
  details: '可在设置中查看更新详情并下载。',
  ignore: '不再提示此版本',
  later: '稍后处理',
  view: '查看更新',
  browserFailed: '无法打开下载页面，请手动访问下方链接',
  notConfigured: '暂无法确认更新。可以从官方页面下载。',
  incompatible: '较新的版本不适用于当前系统。',
  noTarget: '暂时没有适用于当前设备的安全更新。',
  preparingInstall: '正在准备安装。',
  publicReleases: '公开发行',
  early: '早期版本',
  checkFailed: '暂无法确认更新。请重试或打开官方下载页面。',
  unavailable: (sources: string[]) => sources.join('、') + '暂不可用。可访问的来源暂未发现更新。',
  latest: (version: string) => '已是当前系统可用的最新版本（v' + version + '）',
  manual: (source: string) => '手动下载更新（' + source + '）',
  address: (url: string) => '下载页面：' + url,
  downloading: (source: string) => source + ' 下载中',
  welcome: (version: string) => '欢迎使用页隐 v' + version,
  notice: (version: string) => '发现新版本 v' + version,
  available: (version: string) => '发现新版本：v' + version,
};
