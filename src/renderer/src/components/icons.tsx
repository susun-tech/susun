import {
  ArrowLeftRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Database,
  Eye,
  EyeOff,
  FileCode,
  Folder,
  FolderOpen,
  History,
  KeyRound,
  LayoutGrid,
  Link,
  Link2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  PanelRight,
  Pencil,
  Plus,
  Power,
  RotateCw,
  Scan,
  Search,
  Server,
  Settings,
  Sparkles,
  Spline,
  Square,
  SquareFunction,
  Table2,
  TextAlignStart,
  Trash2,
  type LucideIcon,
  Undo2,
  Unplug,
  UserRound,
  X
} from 'lucide-react'

// Susun's icons, from Lucide (lucide-react). Each is named for what
// it means here, and its size is set here, so components don't pick glyphs or sizes themselves.
// They draw in the text colour (currentColor), so they follow the theme and the accent.

// Sizes in pixels. Lucide draws on a 24px grid with 2px lines, so at 16px a line is 1.33px.
// The ER diagram's column markers.
const TINY = 12
const SMALL = 14
const NORMAL = 16
// The activity bar's.
const LARGE = 20

function sized(Glyph: LucideIcon, size: number): () => React.JSX.Element {
  return function Icon(): React.JSX.Element {
    return <Glyph size={size} aria-hidden className="shrink-0" />
  }
}

export const CloseIcon = sized(X, SMALL)
export const ChevronRightIcon = sized(ChevronRight, SMALL)
export const ChevronDownIcon = sized(ChevronDown, SMALL)
// The tables list's tree: a schema (closed or open), a table, a view.
export const SchemaIcon = sized(Folder, SMALL)
export const SchemaOpenIcon = sized(FolderOpen, SMALL)
export const TableIcon = sized(Table2, SMALL)
export const ViewIcon = sized(Eye, SMALL)

// An ER diagram's columns: in the primary key, in a foreign key.
export const PrimaryKeyIcon = sized(KeyRound, TINY)
export const ForeignKeyIcon = sized(Link2, TINY)

export const ShowPasswordIcon = sized(Eye, SMALL)
export const HidePasswordIcon = sized(EyeOff, SMALL)

export const PlusIcon = sized(Plus, NORMAL)
export const RefreshIcon = sized(RotateCw, NORMAL)
export const PanelRightIcon = sized(PanelRight, NORMAL)
export const ChatIcon = sized(MessageSquare, NORMAL)
export const SendIcon = sized(ArrowUp, NORMAL)
export const StopIcon = sized(Square, SMALL)
export const SplitRightIcon = sized(Columns2, NORMAL)
export const MaximizeIcon = sized(Maximize2, NORMAL)
export const RestoreIcon = sized(Minimize2, NORMAL)
export const LinkIcon = sized(Link, NORMAL)
export const DisconnectedIcon = sized(Unplug, NORMAL)
export const PowerIcon = sized(Power, NORMAL)
export const PencilIcon = sized(Pencil, NORMAL)
export const SwitchIcon = sized(ArrowLeftRight, NORMAL)
export const AccountIcon = sized(UserRound, NORMAL)
export const FolderOpenIcon = sized(FolderOpen, NORMAL)
export const TrashIcon = sized(Trash2, NORMAL)
// Takes back a row's being marked for deletion.
export const RestoreRowIcon = sized(Undo2, NORMAL)
export const ServerIcon = sized(Server, NORMAL)
export const SettingsIcon = sized(Settings, NORMAL)
// A table's pages.
export const PreviousIcon = sized(ChevronLeft, NORMAL)
export const NextIcon = sized(ChevronRight, NORMAL)
// Lays an ER diagram out again, undoing the tables' moves.
export const ResetLayoutIcon = sized(LayoutGrid, NORMAL)
export const ZoomInIcon = sized(Plus, SMALL)
export const ZoomOutIcon = sized(Minus, SMALL)
export const FitIcon = sized(Scan, SMALL)
export const LinesIcon = sized(Spline, NORMAL)
export const ReformatIcon = sized(TextAlignStart, NORMAL)
// The command palette's.
export const SearchIcon = sized(Search, NORMAL)
export const CollapseAllIcon = sized(ChevronsDownUp, NORMAL)
export const ExpandAllIcon = sized(ChevronsUpDown, NORMAL)

export const TablesIcon = sized(Database, LARGE)
export const ObjectsIcon = sized(SquareFunction, LARGE)
export const SavedQueriesIcon = sized(FileCode, LARGE)
export const HistoryIcon = sized(History, LARGE)
export const AiIcon = sized(Sparkles, LARGE)
export const SettingsBarIcon = sized(Settings, LARGE)
