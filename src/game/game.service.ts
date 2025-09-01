import { Injectable } from '@nestjs/common';
import { v4 as uuid } from 'uuid';
import type {
  GameState, PlayerId, Piece, PieceType, BoardSize, RpsChoice
} from '../types.js';

const SIZE: BoardSize = { rows: 6, cols: 7 };

function emptyBoard(): GameState['board'] {
  return Array.from({ length: SIZE.rows }, (_, r) =>
    Array.from({ length: SIZE.cols }, (_, c) => ({ r, c }))
  );
}

function inBounds(r: number, c: number) {
  return r >= 0 && r < SIZE.rows && c >= 0 && c < SIZE.cols;
}

function beats(a: RpsChoice, b: RpsChoice): number {
  if (a === b) {
    return 0;
  }
  if ((a === 'rock' && b === 'scissors') ||
      (a === 'scissors' && b === 'paper') ||
      (a === 'paper' && b === 'rock')) {
        return 1;
      }
  return -1;
}

@Injectable()
export class GameService {
  players: Record<PlayerId, { nickname: string; roomId?: string }> = {};
  rooms: Record<string, GameState> = {}; // roomId - state

  createRoom(owner: PlayerId): string {
  this.players[owner] ??= { nickname: 'Guest' }; // ensure player exists
  const id = Math.random().toString(36).slice(2, 8);
  const state: GameState = {
    id,
    size: SIZE,
    board: emptyBoard(),
    pieces: {},
    players: [owner],
    turn: null,
    ready: { [owner]: false },
    playerColors: { [owner]: 'red' },
  };
  this.rooms[id] = state;
  this.players[owner].roomId = id;
  return id;
}

joinRoom(player: PlayerId, roomId: string): boolean {
  this.players[player] ??= { nickname: 'Guest' }; // ensure player exists
  const room = this.rooms[roomId];
  console.log(this.rooms, room, roomId)
  if (!room) {
    return false;
  }
  if (room.players.includes(player)) {
    return true; // already in room
  }
  if (room.players.length >= 2) {
    return false; // full
  }
  room.players.push(player);
  room.ready[player] = false;
  room.playerColors![player] = 'blue'; // assign second player
  this.players[player].roomId = roomId;
  return true;
}

  leaveRoom(player: PlayerId) {
    const roomId = this.players[player]?.roomId;
    if (!roomId) {
      return;
    }
    const room = this.rooms[roomId];
    if (!room) {
      return;
    }
    room.players = room.players.filter(p => p !== player);
    delete room.ready[player];
    if (Object.keys(room.ready).length === 0) {
      delete this.rooms[roomId];
    }
    this.players[player].roomId = undefined;
  }

  setReady(player: PlayerId, ready: boolean) {
    const room = this.getRoomByPlayer(player);
    if (!room) {
      return;
    }
    room.ready[player] = ready;

    if (room.players.length === 2 && room.players.every(p => room.ready[p])) {
      // First turn is creator
      room.turn = room.players[0];
    }
  }

  getRoomByPlayer(player: PlayerId): GameState | undefined {
    const roomId = this.players[player]?.roomId;
    if (!roomId) {
      return undefined;
    }
    return this.rooms[roomId];
    }

  setNickname(player: PlayerId, nickname: string) {
    this.players[player] ??= { nickname };
    this.players[player].nickname = nickname;
  }

  autoPlace(room: GameState, player: PlayerId, startRow: number) {
    // 14 pieces: 1 flag, 1 hole, 4R, 4P, 4S
    const bag: PieceType[] = [
      'flag', 'hole',
      'rock','rock','rock','rock',
      'paper','paper','paper','paper',
      'scissors','scissors','scissors','scissors',
    ];
    // shuffle
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    const coords: { r: number, c: number }[] = [];
    for (let r = startRow; r < startRow + 2; r++) {
      for (let c = 0; c < room.size.cols; c++) {
        coords.push({ r, c });
      }
    }
    // Take first 14 cells
    const target = coords.slice(0, 14);
    target.forEach(({ r, c }, i) => {
      const pieceId = uuid();
      const p: Piece = {
        id: pieceId,
        owner: player,
        type: bag[i],
        revealedTo: new Set<PlayerId>([player]), // owner always sees
      };
      room.pieces[pieceId] = p;
      room.board[r][c].pieceId = pieceId;
    });
  }

  /**
   * Build a "perspective" board for a given viewer:
   * - Own pieces show true types.
   * - Enemy pieces show type only if revealedTo contains viewer; otherwise type=null (hidden).
   */
  perspectiveState(room: GameState, viewer: PlayerId) {
    const cloneBoard = room.board.map(row => row.map(cell => {
      const copy = { ...cell };
      if (copy.pieceId) {
        const piece = room.pieces[copy.pieceId];
        if (piece.owner !== viewer && !piece.revealedTo.has(viewer)) {
          return { ...copy, pieceId: copy.pieceId, _hidden: true, _type: null };
        }
        return { ...copy, _hidden: false, _type: room.pieces[copy.pieceId].type };
      }
      return copy;
    }));
    // shallow copy of pieces metadata only for debugging if needed (not sent)
    return {
      id: room.id,
      size: room.size,
      board: cloneBoard,
      players: room.players.map(pid => ({ id: pid })),
      turn: room.turn,
      winner: room.winner ?? null,
      rps: room.rps ? { waiting: !room.rps.attackerChoice || !room.rps.defenderChoice } : null,
      you: viewer,
      playerColors: room.playerColors,
    };
  }

  move(player: PlayerId, from: {r:number,c:number}, to:{r:number,c:number}): { ok: boolean; reason?: string } {
    const room = this.getRoomByPlayer(player);
    if (!room) {
      return { ok: false, reason: 'no-room' };
    }
    if (room.winner) {
      return { ok: false, reason: 'game-over' };
    }
    if (room.turn !== player) {
      return { ok: false, reason: 'not-your-turn' };
    }
    if (!inBounds(from.r, from.c) || !inBounds(to.r, to.c)) {
      return { ok: false, reason: 'oob' };
    }
    const fromCell = room.board[from.r][from.c];
    const toCell = room.board[to.r][to.c];
    if (!fromCell.pieceId) {
      return { ok: false, reason: 'no-piece' };
    }
    const moving = room.pieces[fromCell.pieceId];
    if (moving.owner !== player) {
      return { ok: false, reason: 'not-your-piece' };
    }
    // Orthogonal one-step
    const dr = Math.abs(from.r - to.r);
    const dc = Math.abs(from.c - to.c);
    if (!((dr === 1 && dc === 0) || (dr === 0 && dc === 1))) {
      return { ok: false, reason: 'bad-move' };
    }
    // If destination has hole -> entering destroys mover
    if (toCell.pieceId && room.pieces[toCell.pieceId].type === 'hole' && room.pieces[toCell.pieceId].owner !== player) {
      // OP's hole destroys our moving piece
      delete room.pieces[fromCell.pieceId];
      fromCell.pieceId = undefined;
      // Hole remains
      this.nextTurn(room);
      return { ok: true };
    }

    // If destination has enemy flag -> win
    if (toCell.pieceId && room.pieces[toCell.pieceId].type === 'flag' && room.pieces[toCell.pieceId].owner !== player) {
      // Move onto flag and win
      delete room.pieces[toCell.pieceId];
      toCell.pieceId = fromCell.pieceId;
      fromCell.pieceId = undefined;
      room.winner = player;
      // reveal attacker to opponent due to capture
      const opp = room.players.find(p => p !== player)!;
      moving.revealedTo.add(opp);
      return { ok: true };
    }

    // Capture / battle?
    if (toCell.pieceId) {
      const defender = room.pieces[toCell.pieceId];
      if (defender.owner === player) {
        return { ok: false, reason: 'occupied' };
      }

      // If same type (rock/rock, paper/paper, scissors/scissors) => trigger RPS popup mini-game
      if (moving.type === defender.type && (moving.type === 'rock' || moving.type === 'paper' || moving.type === 'scissors')) {
        room.rps = {
          cellIdAttacker: moving.id,
          cellIdDefender: defender.id,
        };
        // attacker becomes revealed to defender after a take attempt (as per rule)
        const opp = defender.owner;
        moving.revealedTo.add(opp);
        defender.revealedTo.add(player);
        return { ok: true };
      }

      // Otherwise resolve normal RPS (flag/hole handled above, so here: R/P/S vs R/P/S)
      const result = this.resolveDirect(moving.type as any, defender.type as any);
      if (result > 0) {
        // attacker wins
        const opp = defender.owner;
        moving.revealedTo.add(opp); // reveal after take
        defender.revealedTo.add(player);
        delete room.pieces[defender.id];
        toCell.pieceId = moving.id;
        fromCell.pieceId = undefined;
      } else if (result < 0) {
        // defender wins
        defender.revealedTo.add(player);
        delete room.pieces[moving.id];
        fromCell.pieceId = undefined;
      } else {
        // same type here should have been caught above; safe-guard:
        room.rps = {
          cellIdAttacker: moving.id,
          cellIdDefender: defender.id,
        };
        const opp = defender.owner;
        moving.revealedTo.add(opp);
        defender.revealedTo.add(player);
        return { ok: true };
      }
      this.nextTurn(room);
      return { ok: true };
    }

    // Move to empty cell
    toCell.pieceId = fromCell.pieceId;
    fromCell.pieceId = undefined;
    this.nextTurn(room);
    return { ok: true };
  }

  private nextTurn(room: GameState) {
    if (room.winner) {
      return;
    }
    if (room.players.length < 2) {
      return;
    }
    room.turn = room.players.find(p => p !== room.turn) ?? room.turn;
  }

  private resolveDirect(a: PieceType, b: PieceType): number {
  if (a === 'person' || b === 'person') {
    throw new Error('Invalid piece type: "person" should not be involved in resolveDirect');
  }

  const map: Record<Exclude<PieceType, 'person'>, RpsChoice> = {
    rock: 'rock',
    paper: 'paper',
    scissors: 'scissors',
    flag: 'rock',
    hole: 'rock'
  };

  return beats(map[a as Exclude<PieceType, 'person'>], map[b as Exclude<PieceType, 'person'>]);
}

  submitRps(player: PlayerId, choice: RpsChoice) {
    const room = this.getRoomByPlayer(player);
    if (!room || !room.rps) {
      return;
    }
    const { cellIdAttacker, cellIdDefender } = room.rps;
    const attacker = room.pieces[cellIdAttacker];
    const defender = room.pieces[cellIdDefender];
    if (!attacker || !defender) { 
      room.rps = undefined; return; 
    }

    const isAttacker = attacker.owner === player;
    if (isAttacker) {
      room.rps.attackerChoice = choice;
    }
    else if (defender.owner === player) {
      room.rps.defenderChoice = choice;
    }

    if (room.rps.attackerChoice && room.rps.defenderChoice) {
      const res = beats(room.rps.attackerChoice, room.rps.defenderChoice);
      // find their cells
      let fromCell: {r:number,c:number} | undefined;
      let toCell: {r:number,c:number} | undefined;

      for (let r = 0; r < room.size.rows; r++) {
        for (let c = 0; c < room.size.cols; c++) {
          const pid = room.board[r][c].pieceId;
          if (pid === attacker.id) {
            fromCell = { r, c };
          }
          if (pid === defender.id) {
            toCell = { r, c };
          }
        }
      }
      if (!fromCell || !toCell) { 
        room.rps = undefined; return; 
      }

      if (res > 0) {
        // attacker wins -> moves into defender cell
        const opp = defender.owner;
        attacker.revealedTo.add(opp); // reveal after take
        room.board[toCell.r][toCell.c].pieceId = attacker.id;
        room.board[fromCell.r][fromCell.c].pieceId = undefined;
        delete room.pieces[defender.id];
      } else if (res < 0) {
        // defender wins, attacker removed
        delete room.pieces[attacker.id];
        room.board[fromCell.r][fromCell.c].pieceId = undefined;
      } else {
        // tie: keep rps and wait for new selections
        room.rps.attackerChoice = undefined;
        room.rps.defenderChoice = undefined;
        return;
      }
      room.rps = undefined;
      this.nextTurn(room);
    }
  }
}
