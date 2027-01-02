import { actionErrors, errorMessages, type ErrorCode } from '../data/errors.zh-CN';
import { PDF_IMPORT_ERRORS } from '../types/fileImport';

type ErrorContext = 'open' | 'dropFailed' | 'process' | 'export' | 'settings-read' | 'settings-save' | 'log-folder';
const knownErrors = new Map<string, ErrorCode>();
for (const key of Object.keys(actionErrors) as (keyof typeof actionErrors)[]) {
  if (key !== 'available') knownErrors.set(actionErrors[key], key);
}

export function pdfIntegrityError(error: unknown): string | undefined {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = raw.replace(/^Error invoking remote method 'pdf:process': (?:Error: )?/, '');
  if (message === 'PDF文字映射无法安全保留，已停止处理。') return message;
  if (/^第[1-9]\d*页(?:(?:裁剪图形无法安全处理|裁剪图形与打码区域相交|(?:裁剪)?图形范围无效|图形未能安全移除|图形跨越打码区域|渐变范围无法可靠保留|透明图层无法可靠保留|文字重叠，无法可靠匹配)，已停止处理|图像无法安全地局部打码，本次未生成结果；请先转换该PDF|渐变跨越打码区域，无法安全保留其他内容)。$/.test(message)) return message;
  return /^(?:第[1-9]\d*页|PDF)(?:内容解析失败|图像蒙版无法可靠保留|图像含无法安全清除的裁剪或遮挡内容|含不可见文字|文字或位置发生变化|文字被裁剪或无法可靠识别)，已停止处理。$/.test(message)
    ? message : undefined;
}

/** Translate known failures; never echo arbitrary paths, provider bodies or credentials. */
export function errorCode(error: unknown, context: ErrorContext): ErrorCode {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = raw.replace(/^Error invoking remote method ['"][^'"]+['"]: (?:Error: )?/, '').replace(/^Error: /, '');
  const known = knownErrors.get(message);
  if (known) return known;
  if (message === '系统安全存储不可用') return 'unavailable';
  if (/无法读取遮盖位置/.test(message)) return 'reviewPositions';
  if (message === 'Backend response exceeds IPC byte limit') return 'responseTooLarge';
  if (message === 'Backend response has invalid UTF-8' || message === 'Backend response has invalid JSON' || message === '后端启动通信异常，请重新启动应用') return 'communication';
  if (/Cannot confirm backend termination/.test(message)) return 'termination';
  if (/Backend (?:build identity|contract)|incompatible backend|backend.*(?:identity|startup).*timeout/i.test(message)) return 'startup';
  if (/Python (?:process|backend).*(?:stopped|not running|unavailable)/i.test(message)) return 'backendStopped';
  if (message === PDF_IMPORT_ERRORS.empty) return 'emptyDrop';
  if (message === PDF_IMPORT_ERRORS.fileSize) return 'fileTooLarge';
  if (message === PDF_IMPORT_ERRORS.virtualSize) return 'virtualTooLarge';
  if (message === PDF_IMPORT_ERRORS.sessionSize) return 'storageLimit';
  if (message === PDF_IMPORT_ERRORS.busy) return 'importBusy';
  if (/busy|already in progress/i.test(message)) return 'busy';
  if (/timed? ?out|deadline exceeded/i.test(message)) return 'timeout';
  if (/Request cancelled/i.test(message)) return 'cancelled';
  if (/ENOSPC|No space left on device/i.test(message)) return 'diskFull';
  if (/EACCES|EPERM|Permission(?:Error| denied)/i.test(message)) {
    if (context === 'settings-save') return 'settingsWriteDenied';
    if (context === 'settings-read') return 'settingsReadDenied';
    if (context === 'log-folder') return 'logDenied';
    return context === 'export' ? 'exportDenied' : 'openDenied';
  }
  if (/ENOENT|FileNotFoundError|No such file/i.test(message)) return 'fileMissing';
  if (/Please (?:save|choose a log folder) outside application temporary storage/.test(message)) return 'temporaryStorage';
  if (/Access denied|not allowlisted|Invalid generated|Invalid PDF response/i.test(message)) return 'expired';
  if (/cannot open (?:broken|empty)|Failed to open file|FileDataError|no objects found|password|encrypted document/i.test(message)) return 'invalidPdf';
  if (/XFA/.test(message)) return 'dynamicForm';
  if (/带数字签名/.test(message)) return 'signedPdf';
  if (/无法安全清理嵌入字体/.test(message)) return 'font';
  if (/图像无法安全地局部打码/.test(message)) return 'image';
  if (message === 'OCR page too large') return 'ocrPageTooLarge';
  if (message.includes('Local OCR model unavailable')) return 'localOcr';
  if (/Paddle|Baidu|百度|HTTPS|paddle_api_url/.test(message)) {
    if (/401|403|Token Invalid|invalid.*(?:token|key)|token.*(?:invalid|required)|凭证|requires both/i.test(message)) return 'ocrCredentials';
    if (/HTTPS|URL|paddle_api_url/.test(message)) return 'ocrAddress';
    return 'cloudOcr';
  }
  return context;
}

export function userError(error: unknown, context: ErrorContext): string {
  return errorMessages[errorCode(error, context)];
}
