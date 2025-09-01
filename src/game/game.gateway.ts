import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { GameService } from './game.service.js';
import type { RpsChoice, Piece } from '../types.js';

@WebSocketGateway({ cors: { origin: '*' }, namespace: '/' })
export class GameGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;
  constructor(private readonly gs: GameService) {}

  afterInit() {
    console.log('🚀 WebSocket ready at ws://localhost:4000');
  }

  handleConnection(client: Socket) {
    console.log('✅ Client connected:', client.id);
  }

  handleDisconnect(client: Socket) {
    console.log('❌ Client disconnected:', client.id);
    this.gs.leaveRoom(client.id);
    this.syncRoomFor(client.id);
  }

  // ==== Auth & Lobby ====
  @SubscribeMessage('set_nickname')
  setNickname(client: Socket, { nickname }: { nickname: string }) {
    console.log(`[Auth] ${client.id} -> nickname="${nickname}"`);
    this.gs.setNickname(client.id, nickname);
    client.emit('nickname_ack', { ok: true, nickname });
  }

  @SubscribeMessage('create_room')
  createRoom(client: Socket) {
    const roomId = this.gs.createRoom(client.id);
    console.log(`[Room] ${client.id} created room ${roomId}`);
    client.join(roomId);
    const room = this.gs.rooms[roomId];
    if (room) {
      // Initialize placeholders for Player 1 (creator)
      this.initPlaceholderPiecesForPlayer(room, client.id, 0);
      // Initialize placeholders for the second player's side too (empty owner)
      this.initPlaceholderPiecesForPlayer(room, 'P2_PLACEHOLDER', 4);
    }
    client.emit('room_joined', { roomId });
    this.sync(roomId);
  }

  @SubscribeMessage('join_room')
  joinRoom(client: Socket, { roomId }: { roomId: string }) {
    const ok = this.gs.joinRoom(client.id, roomId);
    console.log(`[Room] ${client.id} join ${roomId} -> ${ok}`);
    if (!ok) {
      return client.emit('error_msg', { message: 'Cannot join room' });
    }
    client.join(roomId);
    client.emit('room_joined', { roomId });
    const room = this.gs.rooms[roomId];

    // If this is now a 2-player room, initialize placeholders
      //const p1 = room.players[0];
      const p2 = room.players[1];
      //this.initPlaceholderPiecesForPlayer(room, p1, 0); // top 2 rows
      this.initPlaceholderPiecesForPlayer(room, p2, 4); // bottom 2 rows

    this.sync(roomId);
  }

  @SubscribeMessage('ready')
  ready(client: Socket, { ready }: { ready: boolean }) {
    this.gs.setReady(client.id, ready);
    const room = this.gs.getRoomByPlayer(client.id);
    if (!room) { 
      return;
    }
    console.log(`[Ready] ${client.id} => ${ready} in room ${room.id}`);
    this.sync(room.id);
  }

  // ==== Game ====
  @SubscribeMessage('get_state')
  getState(client: Socket) {
    this.syncRoomFor(client.id);
  }

  @SubscribeMessage('move')
  move(client: Socket, payload: { from: {r:number,c:number}, to:{r:number,c:number} }) {
    console.log('[Move] from', payload.from, 'to', payload.to, 'by', client.id);
    const res = this.gs.move(client.id, payload.from, payload.to);
    if (!res.ok) {
      client.emit('error_msg', { message: res.reason });
    }
    this.syncRoomFor(client.id);
  }

  @SubscribeMessage('rps_choice')
  rpsChoice(client: Socket, { choice }: { choice: RpsChoice }) {
    console.log('[RPS] choice', choice, 'by', client.id);
    this.gs.submitRps(client.id, choice);
    this.syncRoomFor(client.id);
  }

  @SubscribeMessage('place_piece')
  placePiece(client: Socket, { r, c }: { r: number; c: number }) {
    const room = this.gs.getRoomByPlayer(client.id);
    if (!room) { 
      return;
    }

    // Validate row/col within board bounds
    if (r < 0 || r >= room.board.length || c < 0 || c >= room.board[0].length) {
      client.emit('error_msg', { message: 'Invalid cell position.' });
      return;
    }

    const cell = room.board[r][c];

    // Only allow placement if the cell is empty
    if (cell.pieceId && room.pieces[cell.pieceId].type !== 'person') {
      client.emit('error_msg', { message: 'Cell already occupied' });
      return;
    }

    // Track placement per player
    if (!room.placementData) {
      room.placementData = {};
    }
    if (!room.placementData[client.id]) {
      room.placementData[client.id] = {
        order: ['flag', 'hole'],
        placedCount: 0,
      }
    }

    const placement = room.placementData[client.id];

    // Determine which piece to place
    console.log(room)
    let type: 'flag' | 'hole' | 'rock' | 'paper' | 'scissors';
    if (placement.placedCount < 2) {
      type = placement.order[placement.placedCount];
    } else {
      return;
    }

    const pieceId = `${client.id}-${type}-${Date.now()}`;

    room.pieces[pieceId] = {
      id: pieceId,
      owner: client.id,
      type,
      revealedTo: new Set([client.id]), // owner sees it
    };

    cell.pieceId = pieceId;
    room.placementData[client.id].placedCount = (room.placementData[client.id].placedCount ?? 0) + 1;
    console.log(`[Place] ${client.id} placed ${type} at (${r},${c})`);

    this.sync(room.id);
}

  @SubscribeMessage('randomize')
  randomize(client: Socket) {
    const room = this.gs.getRoomByPlayer(client.id);
    if (!room) {
      return;
    }

    // Ensure flag and hole are placed first
    const placedPieces = Object.values(room.pieces).filter(p => p.owner === client.id);
    const hasFlag = placedPieces.some(p => p.type === 'flag');
    const hasHole = placedPieces.some(p => p.type === 'hole');

    if (!hasFlag || !hasHole) {
      client.emit('error_msg', { message: 'Place your flag and hole first!' });
      return;
    }

    // Remove any old random RPS pieces for this player if re-randomizing
    for (const pieceId of Object.keys(room.pieces)) {
      if (room.pieces[pieceId].owner === client.id && ['rock', 'paper', 'scissors', 'person'].includes(room.pieces[pieceId].type)) {
        delete room.pieces[pieceId];
        for (const row of room.board) {
          for (const cell of row) {
            if (cell.pieceId === pieceId) {
              cell.pieceId = undefined;
            }
          }
        }
      }
    }

  // Randomize rock, paper, scissors pieces for this player
  this.randomizePiecesForPlayer(room, client.id);

  console.log(`[Randomize] ${client.id} randomized their pieces`);
  this.sync(room.id);
}

private randomizePiecesForPlayer(room: any, playerId: string) {
  const types = [
    'rock','rock','rock','rock',
    'paper','paper','paper','paper',
    'scissors','scissors','scissors','scissors'
  ];

  // Only look at empty cells for that player's side (first 2 rows for P1, last 2 for P2)
  const playerIndex = room.players.indexOf(playerId);
  const startRow = playerIndex === 0 ? 0 : 4;
  const rows = room.board.slice(startRow, startRow + 2);
  const emptyCells = rows.flat().filter(cell => !cell.pieceId);

  types.forEach(type => {
    const randomIdx = Math.floor(Math.random() * emptyCells.length);
    const cell = emptyCells.splice(randomIdx, 1)[0];

    const pieceId = `${playerId}-${type}-${Date.now()}-${Math.random()}`;
    room.pieces[pieceId] = {
      id: pieceId,
      owner: playerId,
      type,
      revealedTo: new Set([playerId])
    };

    cell.pieceId = pieceId;
  });
}

  @SubscribeMessage('player_ready')
  playerReady(client: Socket) {
    const room = this.gs.getRoomByPlayer(client.id);
    if (!room) {
      return;
    }

    if (!room.ready) {
      room.ready = {};
    }
    room.ready[client.id] = true;
    console.log(`[Ready] ${client.id} is ready`);

    // Start game when both players ready
    const allReady = room.players.every(pid => room.ready[pid]);
    if (allReady) {
      room.turn = room.players[Math.floor(Math.random() * room.players.length)];
      console.log(`[Game Start] Random turn: ${room.turn}`);
    }

    this.sync(room.id);
  }

  // ==== Sync helpers ====
  private sync(roomId: string) {
    const room = this.gs.rooms[roomId];
    if (!room) {
      return;
    }
    for (const pid of room.players) {
      const state = this.gs.perspectiveState(room, pid);

       // Pieces belonging to this player
      const myPieces = Object.values(room.pieces).filter(p => p.owner === pid);

      // Flags for placement phase
      const myFlagPlaced = myPieces.some(p => p.type === 'flag');
      const myHolePlaced = myPieces.some(p => p.type === 'hole');
      const myPiecesPlaced = myPieces.length;

      const piecesForFrontend = Object.fromEntries(
        Object.entries(room.pieces).map(([id, piece]) => [
          id,
          {
            ...piece,
            type: piece.revealedTo.has(pid) ? piece.type : 'person',
            revealedTo: Array.from(piece.revealedTo),
          },
        ])
      );

      this.server.to(pid).emit('state', {
        ...state,
        pieces: piecesForFrontend ,
        myPiecesPlaced,
        myFlagPlaced,
        myHolePlaced
       });
    }
  }

  private syncRoomFor(playerId: string) {
    const room = this.gs.getRoomByPlayer(playerId);
    if (!room) {
      return;
    }
    this.sync(room.id);
  }

  private randomizePieces(room: any) {
    const types = ['rock','rock','rock','rock','paper','paper','paper','paper','scissors','scissors','scissors','scissors'];

    room.players.forEach((playerId: string, idx: number) => {
      const startRow = idx === 0 ? 0 : 5; // top 2 rows for P1, bottom 2 rows for P2
      const rows = room.board.slice(startRow, startRow + 2);
      const emptyCells = rows.flat().filter((cell) => !cell.type);

      types.forEach((type) => {
        const randomIdx = Math.floor(Math.random() * emptyCells.length);
        const cell = emptyCells.splice(randomIdx, 1)[0];
        cell.type = type;
        cell.owner = playerId;
        cell.revealed = false;
      });
    });
  }

  private initPlaceholderPiecesForPlayer(room: any, playerId: string, startRow: number) {
    const existing = Object.values(room.pieces as Record<string, Piece>).filter(
      (p) => p.owner === playerId && p.type === 'person'
    );
    if (existing.length >= 14) { // already initialized
      return;
    }

    const board = room.board;
    let placed = 0;

    for (let r = startRow; r < startRow + 2; r++) {
      for (let c = 0; c < 7; c++) {
        if (placed >= 14) { 
          return;
        }
        const pieceId = `${playerId}-placeholder-${placed}`;
        board[r][c].pieceId = pieceId;
        room.pieces[pieceId] = {
          id: pieceId,
          owner: playerId,
          type: 'person',
          revealedTo: new Set([playerId])
        };
        placed++;
      }
    }
  }

}
