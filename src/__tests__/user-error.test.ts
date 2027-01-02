import { describe, expect, it } from 'vitest';
import { errorCode, pdfIntegrityError, userError } from '../utils/userError';

describe('actionable error messages', () => {
  it.each([
    '第3页图形跨越打码区域，已停止处理。',
    '第1页裁剪图形与打码区域相交，已停止处理。',
    '第3页图像无法安全地局部打码，本次未生成结果；请先转换该PDF。',
    '第3页渐变范围无法可靠保留，已停止处理。',
    '第3页透明图层无法可靠保留，已停止处理。',
    '第3页渐变跨越打码区域，无法安全保留其他内容。',
    '第9页文字或位置发生变化，已停止处理。',
    '第3页文字重叠，无法可靠匹配，已停止处理。',
    '第2页文字被裁剪或无法可靠识别，已停止处理。',
    '第2页图像含无法安全清除的裁剪或遮挡内容，已停止处理。',
    'PDF文字映射无法安全保留，已停止处理。',
  ])('displays only the controlled PDF reason: %s', (reason) => {
    expect(pdfIntegrityError(reason)).toBe(reason);
    expect(pdfIntegrityError(new Error("Error invoking remote method 'pdf:process': Error: " + reason))).toBe(reason);
    expect(pdfIntegrityError(reason + ' private')).toBeUndefined();
  });

  it('explains an actual Electron file permission rejection without its path or channel', () => {
    const error = new Error("Error invoking remote method 'pdf:process': Error: EPERM: operation not permitted, open '/private/customer.pdf'");
    expect(errorCode(error, 'open')).toBe('openDenied');
    expect(errorCode(error, 'export')).toBe('exportDenied');
    expect(userError(error, 'open')).toBe('无法读取文件，请检查文件权限，或将文件移到可访问的文件夹后重新选择。');
    expect(userError(error, 'export')).toBe('无法保存文件，请检查保存位置的权限，或换一个文件夹后重试。');
  });
  it('retains the safe credential recovery instruction', () => {
    const instruction = '设置已变更或凭证未成功载入，请重新读取设置后再保存。';
    expect(userError(new Error(`Error invoking remote method 'settings:save': Error: ${instruction}`), 'settings-save')).toBe(instruction);
  });
  it('gives a recovery action for malformed PDF and unsupported signature failures', () => {
    expect(userError(new Error('Failed to open file /private/customer.pdf'), 'process')).toContain('未损坏、未加密');
    expect(userError(new Error('暂不处理带数字签名的PDF，请先生成无签名的静态副本'), 'process')).toContain('不带签名的副本');
  });
  it('does not display a provider body or credential on an authorization failure', () => {
    const result = userError(new Error('PaddleOCR job submit failed 401: private-token customer-content'), 'process');
    expect(result).toBe('文字识别服务拒绝了请求，请检查服务凭证和可用额度后重试。');
  });
  it('explains timeout and unconfirmed cancellation as different states', () => {
    expect(userError(new Error('Request deadline exceeded'), 'process')).toContain('处理时间过长');
    expect(userError(new Error('Cannot confirm backend termination'), 'process')).toContain('无法正常停止处理');
  });
  it('distinguishes an oversized scan from an unreadable PDF', () => {
    expect(userError(new Error('OCR page too large'), 'process')).toContain('缩小页面尺寸');
  });
  it('explains bounded IPC failure without exposing content', () => {
    expect(userError(new Error('Backend response exceeds IPC byte limit'), 'process')).toContain('拆分文档');
    for (const reason of ['Backend response has invalid UTF-8', 'Backend response has invalid JSON']) {
      expect(userError(new Error(reason), 'process')).toContain('通信异常');
    }
  });
  it('uses a safe contextual message for unknown objects and arbitrary Chinese errors', () => {
    expect(userError({ message: 'private-token' }, 'settings-save')).toBe('设置保存失败，请重试。');
    expect(userError('内部错误：private-token /private/customer.pdf', 'export')).toBe('无法导出文件，请检查保存位置的权限和可用空间后重试。');
  });
});
