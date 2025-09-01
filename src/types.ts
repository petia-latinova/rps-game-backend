export type PieceType = 'rock' | 'paper' | 'scissors' | 'flag' | 'hole' | 'person';
export type PlayerId = string; // socket.id

export interface Piece {
  id: string;
  owner: PlayerId;
  type: PieceType;
  revealedTo: Set<PlayerId>; // who can see the true type
}

export interface Cell {
  r: number;
  c: number;
  pieceId?: string; // reference into GameState.pieces
}

export interface BoardSize {
  rows: number; // 6
  cols: number; // 7
}

export interface PlayerInfo {
  id: PlayerId;
  nickname: string;
  roomId?: string;
  ready: boolean;
  color: 'red' | 'blue';
}

export type RpsChoice = 'rock' | 'paper' | 'scissors';

export interface RpsPending {
  cellIdDefender: string; // defender pieceId involved
  cellIdAttacker: string; // attacker pieceId
  attackerChoice?: RpsChoice;
  defenderChoice?: RpsChoice;
}

export interface GameState {
  id: string;              // roomId
  size: BoardSize;         // {rows:6, cols:7}
  board: Cell[][];         // cells
  pieces: Record<string, Piece>; // pieceId - Piece
  players: PlayerId[];     // [p1, p2]
  turn: PlayerId | null;   // whose turn
  ready: Record<PlayerId, boolean>;
  winner?: PlayerId;
  rps?: RpsPending;        // present during same-type battle
  placementOrder?: ('flag' | 'hole')[];
  placedCount?: number;
  playerColors?: Record<PlayerId, 'red' | 'blue'>;
  placementData?: {
    [playerId: string]: {
      order: ('flag' | 'hole')[];
      placedCount: number;
    };
  };
}
