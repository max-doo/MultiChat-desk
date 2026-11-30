/**
 * 应用图标统一封装：Material Symbols 连字名 -> Lucide 组件。
 * 详见 docs/archive/2026-11/lucide-migration-plan.md。
 * APP_ICON_MAP 用静态字面量映射保证 tree-shaking，只打包用到的图标。
 */
import type { CSSProperties, SVGProps } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AppWindow,
  ArrowDown,
  ArrowDownAZ,
  ArrowDownToLine,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRight,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpToLine,
  ArrowUpDown,
  ArrowUpRight,
  Baseline,
  Bold,
  BookOpen,
  Bot,
  Brain,
  Briefcase,
  Brush,
  CalendarDays,
  Check,
  CheckCircle2,
  CaseSensitive,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  ChevronsToAxisHorizontal,
  ChevronsUpDown,
  ClipboardList,
  Clock,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Code2,
  Columns2,
  Copy,
  Database,
  DiagramFlowHorizontal,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FileCheck2,
  FileEdit,
  FilePlus,
  FileDown,
  FileSearch,
  FileSignature,
  FileText,
  FileWarning,
  Files,
  FlaskConical,
  Folder,
  FolderBookmark,
  FolderCog,
  FolderOpen,
  FolderPlus,
  FolderOutput,
  FolderX,
  Gauge,
  Gavel,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Globe,
  GripVertical,
  Grid3x3,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  HelpCircle,
  Highlighter,
  History,
  Home,
  Hourglass,
  Image,
  ImageOff,
  Indent,
  Info,
  Italic,
  Key,
  Keyboard,
  Languages,
  LayoutGrid,
  Link2,
  Lock,
  LockOpen,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Loader2,
  LogOut,
  Maximize,
  MapPin,
  MessageCircle,
  MessageSquare,
  MessageSquarePlus,
  MessageSquareText,
  MessagesSquare,
  Microscope,
  Minimize,
  Minus,
  Moon,
  MoonStar,
  MoreHorizontal,
  MousePointerClick,
  Network,
  NotebookPen,
  Outdent,
  Package,
  Paperclip,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PaintBucket,
  Pause,
  PenTool,
  Pencil,
  Pilcrow,
  Pin,
  Play,
  Plus,
  Presentation,
  Quote,
  Redo2,
  RefreshCw,
  Rocket,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Search,
  SearchX,
  SendHorizontal,
  Settings,
  Settings2,
  SlidersHorizontal,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Split,
  Square,
  SquareArrowOutUpRight,
  SquareDashed,
  SquareFunction,
  SquarePen,
  SquareStack,
  Star,
  Strikethrough,
  Subscript,
  Sun,
  Superscript,
  Table,
  Table2,
  TableCellsMerge,
  TableCellsSplit,
  Tag,
  Target,
  Terminal,
  TextQuote,
  TextSelect,
  Trash2,
  Type,
  Underline,
  Undo2,
  Upload,
  Wand2,
  WholeWord,
  WifiOff,
  Wrench,
  X,
  Zap,
  ZoomIn,
  ZoomOut
} from 'lucide-react'

function PdfIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M7 18v-5h1.5a2 2 0 0 1 0 4H7" strokeWidth={1.6} />
      <path d="M12 18v-5h1a2.5 2.5 0 0 1 0 5h-1" strokeWidth={1.6} />
      <path d="M17 13h-1.5v5H17M15.5 15.5H17" strokeWidth={1.6} />
    </svg>
  )
}

function FootnoteIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="4" y="4" width="16" height="16" rx="4" />
      <path d="M10 9.3 11.3 8h1.7v8" />
    </svg>
  )
}

export const APP_ICON_MAP = {
  "account_tree": ListTree,
  "diagram_flow_horizontal": DiagramFlowHorizontal,
  "add": Plus,
  "add_comment": MessageSquarePlus,
  "annotation": MessageSquareText,
  "new_session": MessageSquarePlus,
  "footnote": FootnoteIcon,
  "ads_click": MousePointerClick,
  "apps": LayoutGrid,
  "arrow_back": ArrowLeft,
  "arrow_downward": ArrowDown,
  "arrow_drop_down": ChevronDown,
  "arrow_forward": ArrowRight,
  "arrow_outward": ArrowUpRight,
  "arrow_upward": ArrowUp,
  "arrow_up_to_line": ArrowUpToLine,
  "arrow_down_to_line": ArrowDownToLine,
  "arrow_left_to_line": ArrowLeftToLine,
  "arrow_right_to_line": ArrowRightToLine,
  "article": FileText,
  "attachment": Paperclip,
  "auto_awesome": Sparkles,
  "auto_fix_high": Wand2,
  "auto_stories": BookOpen,
  "bedtime": MoonStar,
  "biotech": Microscope,
  "bolt": Zap,
  "broken_image": ImageOff,
  "build": Wrench,
  "call_split": Split,
  "calendar_month": CalendarDays,
  "center_focus_strong": Maximize,
  "chat": MessageSquare,
  "chat_bubble": MessageCircle,
  "check": Check,
  "check_circle": CheckCircle2,
  "checklist": ListChecks,
  "chevron_left": ChevronLeft,
  "chevron_right": ChevronRight,
  "close": X,
  "cloud_download": CloudDownload,
  "cloud_off": CloudOff,
  "cloud_upload": CloudUpload,
  "code": Code2,
  "compress": Minimize,
  "compress_horizontal": ChevronsToAxisHorizontal,
  "content_copy": Copy,
  "content_cut": Scissors,
  "content_paste": ClipboardList,
  "create_new_folder": FolderPlus,
  "crop_square": Square,
  "dark_mode": Moon,
  "delete": Trash2,
  "delete_outline": Trash2,
  "delete_sweep": Trash2,
  "description": FileText,
  "dns": Database,
  "done": Check,
  "download": Download,
  "drag_indicator": GripVertical,
  "draw": Brush,
  "draft": FileSignature,
  "edit": Pencil,
  "edit_note": NotebookPen,
  "edit_square": SquarePen,
  "error": AlertCircle,
  "expand_less": ChevronUp,
  "expand_more": ChevronDown,
  "file_copy": Files,
  "file_check": FileCheck2,
  "file_edit": FileEdit,
  "file_warning": FileWarning,
  "filter_none": SquareStack,
  "find_in_page": FileSearch,
  "folder": Folder,
  "folder_managed": FolderCog,
  "folder_off": FolderX,
  "folder_open": FolderOpen,
  "folder_output": FolderOutput,
  "folder_special": FolderBookmark,
  "format_align_center": AlignCenter,
  "format_align_justify": AlignJustify,
  "format_align_left": AlignLeft,
  "format_align_right": AlignRight,
  "format_bold": Bold,
  "format_color_fill": PaintBucket,
  "format_color_text": Baseline,
  "format_h1": Heading1,
  "format_h2": Heading2,
  "format_h3": Heading3,
  "format_h4": Heading4,
  "format_h5": Heading5,
  "format_h6": Heading6,
  "format_indent_decrease": Outdent,
  "format_indent_increase": Indent,
  "format_italic": Italic,
  "format_list_bulleted": List,
  "format_list_numbered": ListOrdered,
  "format_quote": Quote,
  "format_strikethrough": Strikethrough,
  "format_underlined": Underline,
  "format_subscript": Subscript,
  "format_superscript": Superscript,
  "forum": MessagesSquare,
  "function": SquareFunction,
  "gavel": Gavel,
  "git_branch": GitBranch,
  "git_commit": GitCommitHorizontal,
  "git_merge": GitMerge,
  "grid_view": LayoutGrid,
  "grid_4x4": Grid3x3,
  "help": HelpCircle,
  "history": History,
  "home": Home,
  "horizontal_rule": Minus,
  "hourglass_empty": Hourglass,
  "hub": Network,
  "image": Image,
  "image_not_supported": ImageOff,
  "info": Info,
  "ink_highlighter": Highlighter,
  "ios_share": SquareArrowOutUpRight,
  "key": Key,
  "keyboard": Keyboard,
  "keyboard_arrow_down": ChevronDown,
  "keyboard_arrow_right": ChevronRight,
  "keyboard_arrow_up": ChevronUp,
  "left_panel_close": PanelLeftClose,
  "left_panel_open": PanelLeftOpen,
  "link": Link2,
  "location_on": MapPin,
  "lock": Lock,
  "lock_open": LockOpen,
  "logout": LogOut,
  "match_case": CaseSensitive,
  "match_word": WholeWord,
  "more_horiz": MoreHorizontal,
  "inventory_2": Package,
  "note_add": FilePlus,
  "notes": Pilcrow,
  "open_in_new": ExternalLink,
  "pause": Pause,
  "pen_tool": PenTool,
  "picture_as_pdf": PdfIcon,
  "pin_drop": Pin,
  "play_arrow": Play,
  "progress_activity": Loader2,
  "psychology": Brain,
  "public": Globe,
  "push_pin": Pin,
  "redo": Redo2,
  "refresh": RefreshCw,
  "remove": Minus,
  "restart_alt": RotateCcw,
  "right_panel_close": PanelRightClose,
  "right_panel_open": PanelRightOpen,
  "rocket_launch": Rocket,
  "rotate_right": RotateCw,
  "save": Save,
  "schedule": Clock,
  "science": FlaskConical,
  "sell": Tag,
  "search": Search,
  "search_off": SearchX,
  "select_all": SquareDashed,
  "send": SendHorizontal,
  "settings": Settings,
  "settings_2": Settings2,
  "shield_alert": ShieldAlert,
  "slideshow": Presentation,
  "smart_toy": Bot,
  "sort": ArrowUpDown,
  "sort_by_alpha": ArrowDownAZ,
  "speed": Gauge,
  "star": Star,
  "stop": Square,
  "summarize": TextQuote,
  "swap_vert": ArrowUpDown,
  "sync": RefreshCw,
  "table": Table,
  "table_chart": Table2,
  "merge_cells": TableCellsMerge,
  "split_cells": TableCellsSplit,
  "terminal": Terminal,
  "track_changes": Target,
  "text_fields": Type,
  "text_select_start": TextSelect,
  "text_snippet": FileText,
  "title": Type,
  "translate": Languages,
  "tune": SlidersHorizontal,
  "travel_explore": FileDown,
  "undo": Undo2,
  "unfold_less": ChevronsDownUp,
  "unfold_more": ChevronsUpDown,
  "upload": Upload,
  "verified_user": ShieldCheck,
  "view_column_2": Columns2,
  "visibility": Eye,
  "visibility_off": EyeOff,
  "warning": AlertTriangle,
  "wb_sunny": Sun,
  "web_asset": AppWindow,
  "wifi_off": WifiOff,
  "work": Briefcase,
  "zoom_in": ZoomIn,
  "zoom_out": ZoomOut
} as const

export type AppIconName = keyof typeof APP_ICON_MAP

const FALLBACK_ICON = AlertTriangle

export interface AppIconProps extends SVGProps<SVGSVGElement> {
  /** Material Symbols 旧连字名（迁移期沿用） */
  name: AppIconName | string
  /** 像素尺寸，等价旧 font-size，默认 24 */
  size?: number | string
  /** 悬浮提示（HTML title 语义，渲染为 <title> 子节点） */
  title?: string
}

export function AppIcon({ name, size, strokeWidth = 2.2, title, style, ...rest }: AppIconProps): JSX.Element {
  const iconEntries = APP_ICON_MAP as Record<string, (props: SVGProps<SVGSVGElement>) => JSX.Element>
  const Comp = iconEntries[name] ?? FALLBACK_ICON
  if (import.meta.env.DEV && !(name in APP_ICON_MAP)) {
    console.warn('[AppIcon] unmapped icon name:', name)
  }
  // 兼容历史透传的 style.fontSize（原字体图标靠 font-size 控尺寸，迁 svg 后由 size 控）
  const fontSize = typeof style?.fontSize === 'number' ? style.fontSize : parseFloat(String(style?.fontSize ?? ''))
  const rawSize = Number(size ?? (Number.isFinite(fontSize) ? fontSize : 24)) || 24
  // Material 字体 glyph 含内建留白（约占 em 的 ~80%），Lucide svg 的 width/height=size 会撑满盒子。
  // 乘光学缩放系数让视觉尺寸对齐原 Material 渲染，避免“图标变大一圈”。
  const OPTICAL_SCALE = 0.85
  const resolvedSize = Math.round(rawSize * OPTICAL_SCALE * 100) / 100
  // verticalAlign:middle 抵消 svg 与相邻文字的基线偏移；strokeWidth 2.2 校准 Lucide 线稿偏细
  const mergedStyle: CSSProperties = { flexShrink: 0, verticalAlign: 'middle', ...style }
  // em 字符串尺寸（如 '1em'）：随上下文 font-size 缩放，乘同一光学系数
  if (typeof size === 'string' && /^\d*\.?\d+em$/.test(size)) {
    const em = parseFloat(size)
    const emSize = `${Math.round(em * OPTICAL_SCALE * 100) / 100}em`
    return (
      <Comp width={emSize} height={emSize} strokeWidth={strokeWidth} data-icon={name} style={mergedStyle} aria-hidden="true" {...rest}>
        {title ? <title>{title}</title> : null}
      </Comp>
    )
  }
  return (
    <Comp width={resolvedSize} height={resolvedSize} strokeWidth={strokeWidth} data-icon={name} style={mergedStyle} aria-hidden="true" {...rest}>
      {title ? <title>{title}</title> : null}
    </Comp>
  )
}

export default AppIcon
