/**
 * 用户反馈问卷配置（飞书问卷链接）。
 * 待填入正式飞书问卷 URL 后，设置页底部入口与「关于」页内嵌问卷将自动生效。
 */
export const FEEDBACK_SURVEY_URL = 'https://my.feishu.cn/share/base/form/shrcn5etdETIChlB8al3sHvxZdd'

/**
 * 使用系统默认浏览器打开反馈问卷链接。
 */
export async function openFeedbackInBrowser(): Promise<{ success: boolean; error?: string }> {
  const url = FEEDBACK_SURVEY_URL.trim()
  if (!url) {
    return { success: false, error: '反馈问卷链接暂未配置' }
  }
  if (!window.api?.openExternal) {
    return { success: false, error: '当前环境不支持打开外部链接' }
  }
  return window.api.openExternal(url)
}
