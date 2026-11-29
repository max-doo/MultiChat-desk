/**
 * genoffice 编辑器宿主引导：模块级一次性装配（样式、i18n、键位层）。
 * 幂等——首个编辑器挂载时执行一次。
 */
import { setModuleLang } from '../../../../../vendor/genoffice-docs/i18n/locale'
import { installKeyLayer } from '../../../../../vendor/genoffice-docs/key-layer'

import '../../../../../vendor/genoffice-docs/styles.css'
import '../../../../../vendor/genoffice-docs/fonts/fonts.css'
import '../../../../../vendor/genoffice-docs/fonts/fonts.generated.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/tokens.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/color-picker.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/dropdown.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/find-panel.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/image-dialogs.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/image-viewer.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/ribbon-collapse.css'
import '../../../../../vendor/genoffice-docs/pkgs/ui/screentip.css'

let installed = false

export function installGenOfficeHost(): void {
  if (installed) return
  installed = true
  // workbench 应用界面为简体中文；vendor 文案随宿主语言固定
  setModuleLang('zh')
  installKeyLayer()
}
