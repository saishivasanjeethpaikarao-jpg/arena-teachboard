export type StrokeTool = 'pen' | 'highlighter' | 'eraser' | 'laser' | 'pan';

export interface ViewportState {
  zoom: number; // 0.5..2.5
  panX: number; // normalized -0.8..0.8
  panY: number; // normalized -0.8..0.8
}

export type CanvasPattern =
  | 'plain'
  | 'grid'
  | 'dots'
  | 'ruled'
  | 'graph'
  | 'blackboard';

export interface CanvasSettings {
  pattern: CanvasPattern;
  spacing: number; // px (16..56)
  boardColor: string; // hex or 'auto'
  docScale: number; // 0.55..1.0 (1.0 = full slide, <1.0 = margin space around locked PDF)
  layoutMode?: 'single' | 'continuous';
}

export interface Point {
  x: number; // Normalized 0..1 relative to slide width
  y: number; // Normalized 0..1 relative to slide height
}

export interface Stroke {
  id: string;
  tool: 'pen' | 'highlighter' | 'eraser';
  color: string;
  size: number; // Normalized relative to slide width
  opacity?: number; // 0.1..1 pen/marker; absent on older saved strokes
  points: Point[];
}

export interface RoomPresence {
  laptops: number;
  phones: number;
}

export interface RoomState {
  code: string;
  title: string;
  ownerId: string | null;
  fileName: string | null;
  hasFile: boolean;
  fileVersion: number;
  totalPages: number;
  currentPage: number;
  strokesByPage: Record<string, Stroke[]>;
  redoCountByPage?: Record<string, number>;
  canvasSettings?: CanvasSettings;
  viewport?: ViewportState;
  presence: RoomPresence;
  present?: boolean;
  recordingState?: { status: 'idle' | 'recording' | 'paused'; seconds: number };
  updatedAt?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  provider: 'google' | 'local';
  createdAt?: number;
}

export type WorkspaceTab = 'rooms' | 'library' | 'join' | 'profile';

export interface UserPreferences {
  defaultPattern: CanvasPattern;
  defaultLayoutMode: 'single' | 'continuous';
}

export interface SavedRoomSummary {
  code: string;
  title: string;
  fileName: string | null;
  hasFile: boolean;
  totalPages: number;
  currentPage: number;
  strokeCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryItem {
  id: string;
  name: string;
  kind: 'pdf' | 'pptx' | 'image';
  mimeType: string;
  sizeBytes: number;
  totalPages: number;
  createdAt: number;
}
