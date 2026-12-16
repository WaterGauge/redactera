import type { MatchKind } from '../types/processing';

export const preview = {
  textLimit: '本页文字过多，无法显示文字内容。',
  error: '无法预览 PDF。请重新加载；若仍失败，请检查文件是否过大、损坏、加密或无权读取。',
  outOfRange: '提示中的页码超出这份 PDF，请检查原文。',
  name: 'PDF 预览',
  previous: '上一页',
  pageNumber: '预览页码',
  next: '下一页',
  zoomOut: '缩小',
  zoom: '预览缩放',
  zoomIn: '放大',
  fitPage: '适合整页',
  page: '整页',
  fitWidth: '适合宽度',
  width: '宽度',
  loading: '正在加载页面…',
  retry: '重新加载',
  viewport: 'PDF 页面滚动区',
  textError: '无法读取本页文字，页面图像仍可查看。',
  text: '本页文字',
  textHelp: '文字顺序可能与原件不同。',
  pageStatus: (page: number, total: number | undefined, marked: boolean) =>
    '第 ' + page + ' 页，共 ' + total + ' 页' + (marked ? '，已标出所选遮盖区域' : ''),
  pageImage: (page: number) => 'PDF 第 ' + page + ' 页',
};

export const imageExport = {
  title: '导出为图片',
  close: '关闭导出窗口',
  description: '每页一张 PNG，保存为 ZIP 文件。',
  quality: '图片清晰度',
  help: '数值越高，图片尺寸和文件体积越大。仅用于本次导出。',
  cancel: '取消',
  save: '选择保存位置',
};

export const warningText = {
  title: '处理提示',
  uncertain: '部分文字可能未被准确识别，敏感内容可能未被遮盖。请对照原件核对本页打码结果。',
  recognized: '查看识别结果',
  risk: '未识别的文字可能仍在导出文件中。',
  crossLine: (word: string) => '“' + word + '”跨越多行，请核对打码位置。',
  coarse: (word: string, block: boolean) => '无法准确定位“' + word + '”，已遮盖' + (block ? '整个文本块' : '整行') + '。请检查是否遮盖了需要保留的文字。',
  related: '相关文本',
  count: (n: number) => '处理提示（' + n + '）',
  missing: '未找到的文字可能仍在文件中，请核对原件和输入内容。',
  viewPage: (page: number) => '查看第 ' + page + ' 页',
  page: (page: number) => '第 ' + page + ' 页',
};

const matchLabels = { existing: '原件已有遮盖', approximate: '近似匹配', mixed: '精确及近似匹配', exact: '精确匹配' };

export const review = {
  title: '打码结果',
  noMatch: '未找到匹配',
  locateExisting: '查看原件已有的遮盖位置',
  existingHelp: '导出时会应用原件已有的遮盖，移除遮盖下的内容。',
  navigation: '遮盖位置导航',
  previous: '上一处遮盖',
  index: '遮盖位置序号',
  next: '下一处遮盖',
  position: '位置',
  masked: (n: number) => '已打码 ' + n + ' 处',
  processed: (pages: number) => '已处理 ' + pages + ' 页',
  locate: (word: string) => '查看“' + word + '”的遮盖位置',
  count: (n: number, approximate: number) =>
    n ? n + ' 处' + (approximate ? ' · 近似 ' + approximate + ' 处' : '') : '未找到',
  existing: (n: number) => '原件已有 ' + n + ' 处遮盖',
  location: (kind: MatchKind | 'existing', page: number) => matchLabels[kind] + ' · 第 ' + page + ' 页',
};
