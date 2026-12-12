import { EventEmitter } from 'events';
import { ConnectionManager } from './connectionManager';
import { createAudioPlayer } from '@discordjs/voice';

const mockDestroy = jest.fn();
const mockOn = jest.fn();
const mockGetVoiceConnection = jest.fn();

jest.mock('@discordjs/voice', () => ({
  getVoiceConnection: (...args: unknown[]) => mockGetVoiceConnection(...args),
  createAudioPlayer: jest.fn(() => ({
    stop: jest.fn(),
    on: jest.fn()
  })),
  VoiceConnectionStatus: {
    Disconnected: 'disconnected',
    Signalling: 'signalling',
    Connecting: 'connecting',
    Ready: 'ready',
    Destroyed: 'destroyed'
  },
  VoiceConnectionDisconnectReason: {
    0: 'WebSocketClose',
    1: 'AdapterUnavailable',
    2: 'EndpointRemoved',
    3: 'Manual',
    WebSocketClose: 0,
    AdapterUnavailable: 1,
    EndpointRemoved: 2,
    Manual: 3
  },
  AudioPlayerStatus: {
    Idle: 'idle',
    Buffering: 'buffering',
    Playing: 'playing',
    Paused: 'paused',
    AutoPaused: 'autopaused'
  },
  entersState: jest.fn().mockRejectedValue(new Error('timeout'))
}));

// 状態遷移・error イベントを実際に発火させるためのモック
function createEmitterConnection (channelId = 'channel1') {
  return Object.assign(new EventEmitter(), {
    destroy: jest.fn(),
    joinConfig: { channelId }
  });
}

function createEmitterPlayer () {
  return Object.assign(new EventEmitter(), {
    stop: jest.fn()
  });
}

function createMockConnection (guildId: string, channelId = 'channel1') {
  const connection = {
    destroy: mockDestroy,
    on: mockOn,
    rejoinAttempts: 0,
    state: { status: 'ready' },
    guildId,
    joinConfig: { channelId }
  };
  return connection;
}

describe('ConnectionManager', () => {
  let manager: ConnectionManager;

  beforeEach(() => {
    jest.clearAllMocks();
    manager = new ConnectionManager();
  });

  describe('register', () => {
    it('接続とプレイヤーを登録できる', () => {
      const connection = createMockConnection('guild1') as any;
      const player = createAudioPlayer() as any;

      manager.register('guild1', connection, player);

      expect(manager.getPlayer('guild1')).toBe(player);
    });

    it('同じギルドIDで上書き登録できる', () => {
      const connection1 = createMockConnection('guild1') as any;
      const player1 = createAudioPlayer() as any;
      const connection2 = createMockConnection('guild1') as any;
      const player2 = createAudioPlayer() as any;

      manager.register('guild1', connection1, player1);
      manager.register('guild1', connection2, player2);

      expect(manager.getPlayer('guild1')).toBe(player2);
    });

    it('上書き登録時に旧接続を破棄する', () => {
      const connection1 = createMockConnection('guild1') as any;
      const player1 = createAudioPlayer() as any;
      const connection2 = createMockConnection('guild1') as any;
      const player2 = createAudioPlayer() as any;

      manager.register('guild1', connection1, player1);
      manager.register('guild1', connection2, player2);

      expect(mockDestroy).toHaveBeenCalledTimes(1);
    });
  });

  describe('getPlayer', () => {
    it('未登録のギルドIDの場合、undefinedを返す', () => {
      expect(manager.getPlayer('unknown')).toBeUndefined();
    });
  });

  describe('remove', () => {
    it('接続を破棄しエントリを削除する', () => {
      const connection = createMockConnection('guild1') as any;
      const player = createAudioPlayer() as any;

      manager.register('guild1', connection, player);
      manager.remove('guild1');

      expect(mockDestroy).toHaveBeenCalled();
      expect(manager.getPlayer('guild1')).toBeUndefined();
    });

    it('プレイヤーを停止する', () => {
      const connection = createMockConnection('guild1') as any;
      const player = createAudioPlayer() as any;

      manager.register('guild1', connection, player);
      manager.remove('guild1');

      expect(player.stop).toHaveBeenCalled();
    });

    it('未登録のギルドIDを削除しても例外を投げない', () => {
      expect(() => manager.remove('unknown')).not.toThrow();
    });
  });

  describe('destroyAll', () => {
    it('全ての接続を破棄する', () => {
      const connection1 = createMockConnection('guild1') as any;
      const player1 = createAudioPlayer() as any;
      const connection2 = createMockConnection('guild2') as any;
      const player2 = createAudioPlayer() as any;

      manager.register('guild1', connection1, player1);
      manager.register('guild2', connection2, player2);

      manager.destroyAll();

      expect(mockDestroy).toHaveBeenCalledTimes(2);
      expect(manager.getPlayer('guild1')).toBeUndefined();
      expect(manager.getPlayer('guild2')).toBeUndefined();
    });

    it('全てのプレイヤーを停止する', () => {
      const connection1 = createMockConnection('guild1') as any;
      const player1 = createAudioPlayer() as any;
      const connection2 = createMockConnection('guild2') as any;
      const player2 = createAudioPlayer() as any;

      manager.register('guild1', connection1, player1);
      manager.register('guild2', connection2, player2);

      manager.destroyAll();

      expect(player1.stop).toHaveBeenCalled();
      expect(player2.stop).toHaveBeenCalled();
    });

    it('登録がない場合でも例外を投げない', () => {
      expect(() => manager.destroyAll()).not.toThrow();
    });
  });

  describe('getChannelId', () => {
    it('登録済みのギルドIDに対して接続中のチャンネルIDを返す', () => {
      const connection = createMockConnection('guild1', 'channel1') as any;
      const player = createAudioPlayer() as any;

      manager.register('guild1', connection, player);

      expect(manager.getChannelId('guild1')).toBe('channel1');
    });

    it('未登録のギルドIDに対してundefinedを返す', () => {
      expect(manager.getChannelId('unknown')).toBeUndefined();
    });
  });

  describe('状態のログ', () => {
    let logSpy: jest.SpyInstance;
    let errorSpy: jest.SpyInstance;
    let connection: ReturnType<typeof createEmitterConnection>;
    let player: ReturnType<typeof createEmitterPlayer>;

    beforeEach(() => {
      logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      connection = createEmitterConnection();
      player = createEmitterPlayer();
      manager.register('guild1', connection as any, player as any);
    });

    afterEach(() => {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    });

    describe('ボイス接続', () => {
      it('状態が変わったら遷移をログに出す', () => {
        connection.emit('stateChange', { status: 'signalling' }, { status: 'connecting' });
        expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): signalling → connecting');
      });

      it('Ready になったこともログに出す', () => {
        connection.emit('stateChange', { status: 'connecting' }, { status: 'ready' });
        expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): connecting → ready');
      });

      it('状態が同じままの stateChange はログに出さない', () => {
        // 接続内部の networking が入れ替わっただけでも stateChange は発火する
        connection.emit('stateChange', { status: 'ready' }, { status: 'ready' });
        expect(logSpy).not.toHaveBeenCalled();
      });

      it('切断時は切断理由と WebSocket のクローズコードを付ける', () => {
        connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected', reason: 0, closeCode: 4017 });
        expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): ready → disconnected (reason=WebSocketClose, closeCode=4017)');
      });

      it('クローズコードがない切断は切断理由だけを付ける', () => {
        connection.emit('stateChange', { status: 'ready' }, { status: 'disconnected', reason: 2 });
        expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): ready → disconnected (reason=EndpointRemoved)');
      });

      it('接続中に WebSocket が閉じられたらクローズコードをログに出す', () => {
        // connecting → signalling に戻る経路では、接続の状態にクローズコードが残らないため
        const networking = new EventEmitter();
        connection.emit('stateChange', { status: 'signalling' }, { status: 'connecting', networking });
        logSpy.mockClear();

        networking.emit('close', 4017);

        expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): WebSocket が閉じられました (closeCode=4017)');
      });

      it('同じ networking のまま状態が変わっても close の listener を重ねて付けない', () => {
        const networking = new EventEmitter();
        connection.emit('stateChange', { status: 'signalling' }, { status: 'connecting', networking });
        connection.emit('stateChange', { status: 'connecting', networking }, { status: 'ready', networking });
        logSpy.mockClear();

        networking.emit('close', 4006);

        expect(logSpy).toHaveBeenCalledTimes(1);
      });

      it('再接続で networking が作り直されたら新しい networking の close もログに出す', () => {
        const networking1 = new EventEmitter();
        const networking2 = new EventEmitter();
        connection.emit('stateChange', { status: 'signalling' }, { status: 'connecting', networking: networking1 });
        connection.emit('stateChange', { status: 'connecting', networking: networking1 }, { status: 'signalling' });
        connection.emit('stateChange', { status: 'signalling' }, { status: 'connecting', networking: networking2 });
        logSpy.mockClear();

        networking2.emit('close', 4006);

        expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): WebSocket が閉じられました (closeCode=4006)');
      });

      it('error イベントはエラーログに出し、プロセスを落とさない', () => {
        // listener がない EventEmitter の error は例外になり、プロセスごと落ちる
        const error = new Error('UDP 接続失敗');
        expect(() => connection.emit('error', error)).not.toThrow();
        expect(errorSpy).toHaveBeenCalledWith('ボイス接続エラー (guild1):', error);
      });
    });

    describe('プレイヤー', () => {
      it('自動一時停止になったらログに出す', () => {
        player.emit('stateChange', { status: 'playing' }, { status: 'autopaused' });
        expect(logSpy).toHaveBeenCalledWith('プレイヤー (guild1): playing → autopaused');
      });

      it('自動一時停止から復帰したらログに出す', () => {
        player.emit('stateChange', { status: 'autopaused' }, { status: 'playing' });
        expect(logSpy).toHaveBeenCalledWith('プレイヤー (guild1): autopaused → playing');
      });

      it('通常の再生の遷移はログに出さない（発言ごとに出てうるさいため）', () => {
        player.emit('stateChange', { status: 'idle' }, { status: 'buffering' });
        player.emit('stateChange', { status: 'buffering' }, { status: 'playing' });
        player.emit('stateChange', { status: 'playing' }, { status: 'idle' });
        expect(logSpy).not.toHaveBeenCalled();
      });

      it('error イベントはエラーログに出し、プロセスを落とさない', () => {
        const error = new Error('ffmpeg が異常終了');
        expect(() => player.emit('error', error)).not.toThrow();
        expect(errorSpy).toHaveBeenCalledWith('再生エラー (guild1):', error);
      });
    });

    it('上書き登録で破棄された旧接続のログには旧接続のギルドIDが出る', () => {
      // 再登録後に旧接続が destroyed に遷移しても、ギルドIDが分かるようにする
      const connection2 = createEmitterConnection();
      manager.register('guild1', connection2 as any, createEmitterPlayer() as any);
      connection.emit('stateChange', { status: 'ready' }, { status: 'destroyed' });
      expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): ready → destroyed');
    });
  });

  describe('has', () => {
    it('登録済みのギルドIDに対してtrueを返す', () => {
      const connection = createMockConnection('guild1') as any;
      const player = createAudioPlayer() as any;

      manager.register('guild1', connection, player);

      expect(manager.has('guild1')).toBe(true);
    });

    it('未登録のギルドIDに対してfalseを返す', () => {
      expect(manager.has('unknown')).toBe(false);
    });
  });
});
