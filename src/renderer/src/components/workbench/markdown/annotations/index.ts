/**
 * 批注系统（Decoration 投影方案）公共出口。
 * 装配通道见 docs/workbench/markdown-annotation-tiptap-design.md §9 挂接清单。
 */

export {
  createAnnotationPmPlugin,
  createAnnotationExtension,
  getAnnotationPluginState,
  setAnnotationActionOnTr,
  annotationPluginKey,
  ANNOTATION_META_KEY,
  ANNOTATION_ID_ATTR,
  type AnnotationPluginAction,
  type AnnotationPluginState,
  type AnnotationTracker
} from './annotationDecorations'

export {
  buildAnnotationTextModel,
  type AnnotationTextModel,
  type AnnotationTextUnit,
  type AnnotationBlockInfo,
  type PmDocLike,
  type PmNodeLike
} from './pmTextModel'

export {
  resolveAnnotationsOnModel,
  resolveFromTracker,
  retentionOf,
  DRIFT_RETENTION_THRESHOLD,
  type AnnotationResolutionResult,
  type TrackerHit
} from './anchorResolution'

export {
  createAnnotationBridge,
  type AnnotationBridge,
  type AnnotationBridgeDeps,
  type AnnotationBridgeIntent,
  type AnnotationEditorLike,
  type AnnotationStoreLike,
  type WorkbenchStoreLike,
  type AnnotationApiLike
} from './annotationBridge'

export { emitAnnotationUiIntent, subscribeAnnotationUiIntents } from './annotationIntents'
export { default as AnnotationUiHost } from './AnnotationUiHost'