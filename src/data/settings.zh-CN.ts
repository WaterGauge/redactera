import type { OcrMode, RedactionScope } from '../types/settings';
import { workbench } from './workbench.zh-CN';

export const pages = { ocr: '文字识别', rules: '匹配与打码', appearance: '通用与外观', update: '更新', about: '关于与法律', advanced: '高级' };

export const OCR_OPTIONS: { value: OcrMode; label: string; desc: string }[] = [
  { value: 'local', label: workbench.ocr.local, desc: '在本机识别，不上传文档' },
  { value: 'paddle', label: workbench.ocr.paddle, desc: '将含打码前原文的 PDF 副本上传至配置的服务' },
  { value: 'baidu', label: workbench.ocr.baidu, desc: '将打码前的页面图像上传至百度 OCR' },
];

export const matchingHelp: Record<OcrMode, string> = {
  local: '支持行内精确和近似匹配。精确匹配可跨词，也可连接位置相邻、对齐的行。',
  baidu: '支持行内精确和近似匹配。精确匹配可跨词，也可连接位置相邻、对齐的行。',
  paddle: '支持行内精确和近似匹配。精确匹配可跨词，也可在同一文本块内跨相邻行。',
};

export const cloudScopeHelp = {
  baidu: '百度 OCR 只提供行框。即使只匹配到部分文字，也会遮盖整行。',
  paddle: 'PaddleOCR 服务按文本块定位。“整段”会遮盖匹配文字所在的整个文本块。',
};

export const REDACTION_SCOPE_OPTIONS: { value: RedactionScope; label: string; desc: string }[] = [
  { value: 'strict', label: '严格', desc: '遮盖范围贴近目标文字，尽量保留周围内容。' },
  { value: 'normal', label: '常规', desc: '遮盖范围适度延伸至目标文字周围，兼顾遮盖完整与内容保留。' },
  { value: 'loose', label: '宽松', desc: '遮盖范围进一步扩大，可能覆盖部分相邻文字。' },
  { value: 'line', label: '整行', desc: '遮盖范围扩大至目标文字所在的整行文字。' },
  { value: 'paragraph', label: '整段', desc: '遮盖范围扩大至目标文字所在的整段文字。' },
];

export const labels = {
  readFailed: '无法读取设置，请重试。当前不会保存或覆盖原设置。',
  languageReadFailed: '无法读取法律文件的语言偏好。',
  languageSaveFailed: '无法保存语言偏好，请重试。',
  saveFailed: '设置保存失败',
  valid: '验证成功',
  invalid: '验证失败，请检查 API Key 和 Secret Key',
  validationFailed: '无法验证，请检查网络后重试',
  close: '关闭设置',
  categories: '设置分类',
  ocrMode: '识别方式',
  cloudInfo: '云端识别发生在打码前。数据如何使用、保存和删除，由服务方决定。',
  privacyLink: '阅读隐私说明',
  localFallback: '云识别尚未授权，当前使用本地识别。',
  authorize: '授权云识别…',
  paddle: 'PaddleOCR 配置',
  editCredentials: '编辑已保存的凭据',
  address: '服务地址（HTTPS）',
  addressHint: '填写服务提供方给出的 HTTPS 地址',
  token: '访问令牌（Token）',
  saved: '已保存',
  baidu: '百度 OCR 配置',
  validating: '验证中...',
  validate: '验证配置',
  validationHelp: '验证仅将密钥发送给百度，用于获取访问令牌。',
  dpi: '识别图像分辨率（DPI）',
  dpiHelp: '本地和百度文字识别时使用，也作为 PNG 导出的默认值。',
  fuzzy: '匹配相似文字',
  fuzzyHelp: '对至少4个字符的关键词匹配相似文字，可能扩大遮盖范围。',
  threshold: '最低相似度',
  historicalThreshold: '调整后最低为 50%，每档相差 5 个百分点。',
  scope: '遮盖范围',
  theme: '主题',
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
  motion: '动态效果',
  off: '关闭',
  automaticUpdates: '自动检查更新',
  developer: '开发者模式',
  loggingHelp: '记录运行日志，便于排查问题。修改后请重启页隐。',
  folder: '日志文件夹',
  noFolder: '未选择文件夹',
  folderFailed: '未获取到日志目录',
  chooseFolder: '选择文件夹',
  license: '开源许可',
  terms: '使用条款',
  privacy: '隐私说明',
  reading: '正在读取设置...',
  retry: '重试读取',
  cancel: '取消',
  saving: '正在保存...',
  save: '保存',
};
