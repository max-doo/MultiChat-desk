/**
 * Vendored from genoffice packages/electron-utils/src/ooxml-encryption.ts 的检测半边
 * （上游 commit 2c17f6a8，见 ../UPSTREAM.md）。
 *
 * 裁剪：只保留 isEncryptedOoxml / isCfbFile——加密 docx 的识别与解密是两件事，
 * 识别只需要容器魔数与流名检查；解密链（officecrypto-tool 依赖）本期不移植，
 * 加密文档在调用点按上游语义返回 needsPassword 标记由渲染层提示。
 */

const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const ENCRYPTED_STREAM_UTF16 = Buffer.from('EncryptedPackage', 'utf16le')

export function isCfbFile(bytes: Buffer): boolean {
  return bytes.length >= CFB_MAGIC.length && bytes.subarray(0, 8).equals(CFB_MAGIC)
}

/** Encrypted Office documents wrap the OOXML ZIP package in a CFB container. */
export function isEncryptedOoxml(bytes: Buffer): boolean {
  return isCfbFile(bytes) && bytes.includes(ENCRYPTED_STREAM_UTF16)
}
