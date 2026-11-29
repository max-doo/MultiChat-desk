import { defineStrings } from '@genoffice/i18n'

/** Strings for the Zotero ribbon tab. */
export const zoteroStrings = defineStrings({
  zh: {
    zoteroCitation: '添加/编辑引文',
    zoteroCitationTip: '使用 Zotero 添加引文；光标在现有引文中时可编辑',
    zoteroBibliography: '添加/编辑参考文献表',
    zoteroBibliographyTip: '使用 Zotero 添加或编辑参考文献表',
    zoteroRefresh: '刷新',
    zoteroRefreshTip: '刷新全部 Zotero 引文和参考文献表',
    zoteroDocumentSettingsTip: 'Zotero 文档设置',
    zoteroDocumentPreferences: '文档首选项',
    zoteroRemoveCodes: '取消引文链接',
    zoteroRemoveCodesTip: '将 Zotero 引文和参考文献表转为普通文本，之后 Zotero 不再更新它们',
    zoteroConnectionError: '无法连接 Zotero。请先启动 Zotero，并保持桌面程序运行。',
    zoteroOperationError: 'Zotero 操作失败。',
    zoteroNoteFieldsUnsupported:
      '此文档的脚注或尾注中含有 Zotero 引文，GenOffice 目前还不能更新它们。为保持参考文献表完整，已停用此文档的 Zotero 命令。',
    zoteroGroup: 'Zotero',
  },
  en: {
    zoteroCitation: 'Add/Edit Citation',
    zoteroCitationTip: 'Add a citation with Zotero; place the cursor in a citation to edit it',
    zoteroBibliography: 'Add/Edit Bibliography',
    zoteroBibliographyTip: 'Add or edit the bibliography with Zotero',
    zoteroRefresh: 'Refresh',
    zoteroRefreshTip: 'Refresh all Zotero citations and bibliographies',
    zoteroDocumentSettingsTip: 'Zotero document settings',
    zoteroDocumentPreferences: 'Document Preferences',
    zoteroRemoveCodes: 'Unlink Citations',
    zoteroRemoveCodesTip:
      'Turn Zotero citations and bibliographies into plain text that Zotero no longer updates',
    zoteroConnectionError: 'Unable to connect to Zotero. Start Zotero and keep it running.',
    zoteroOperationError: 'The Zotero operation failed.',
    zoteroNoteFieldsUnsupported:
      'This document has Zotero citations in footnotes or endnotes, which GenOffice cannot update yet. Zotero commands are turned off here so the bibliography stays intact.',
    zoteroGroup: 'Zotero',
  },
})
