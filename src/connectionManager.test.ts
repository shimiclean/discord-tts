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
function createEmitterConnection (status = 'ready', channelId: string | null = 'channel1') {
  return Object.assign(new EventEmitter(), {
    destroy: jest.fn(),
    subscribe: jest.fn(),
    state: { status },
    joinConfig: { channelId }
  });
}

type EmitterConnection = ReturnType<typeof createEmitterConnection>;

// 状態を変えて stateChange を発火する（実際の VoiceConnection と同じく state も更新する）
function changeStatus (connection: EmitterConnection, status: string): void {
  const oldState = connection.state;
  connection.state = { status };
  connection.emit('stateChange', oldState, connection.state);
}

// 再接続で作られる新しい接続（既定では Ready にならない）
const mockRejoin = jest.fn((_guildId: string, _channelId: string) => createEmitterConnection('signalling'));
const mockNotifyLeave = jest.fn();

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
    jest.useFakeTimers();
    manager = new ConnectionManager({ rejoin: mockRejoin as any, notifyLeave: mockNotifyLeave });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('Ready にならない接続の自動再接続', () => {
    let warnSpy: jest.SpyInstance;
    let errorSpy: jest.SpyInstance;
    let player: ReturnType<typeof createEmitterPlayer>;

    beforeEach(() => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      player = createEmitterPlayer();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    // 直近の再接続で作られた接続
    const lastRejoined = (): EmitterConnection => mockRejoin.mock.results[mockRejoin.mock.results.length - 1].value;

    it('登録から15秒以内に Ready にならなければ、同じチャンネルに参加し直してプレイヤーをつなぎ直す', () => {
      const connection = createEmitterConnection('signalling');
      manager.register('guild1', connection as any, player as any);

      jest.advanceTimersByTime(15_000);

      expect(connection.destroy).toHaveBeenCalled();
      expect(mockRejoin).toHaveBeenCalledWith('guild1', 'channel1');
      expect(lastRejoined().subscribe).toHaveBeenCalledWith(player);
      // 一時停止中の読み上げを再接続後に再生できるよう、プレイヤーは使い回す
      expect(manager.getPlayer('guild1')).toBe(player);
      expect(warnSpy).toHaveBeenCalledWith('ボイス接続 (guild1): 15秒以内に Ready にならないため再接続します (1/3)');
    });

    it('14.999秒の時点ではまだ再接続しない', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

      jest.advanceTimersByTime(14_999);
      expect(mockRejoin).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(mockRejoin).toHaveBeenCalledTimes(1);
    });

    it('15秒以内に Ready になれば再接続しない', () => {
      const connection = createEmitterConnection('signalling');
      manager.register('guild1', connection as any, player as any);

      jest.advanceTimersByTime(10_000);
      changeStatus(connection, 'ready');
      jest.advanceTimersByTime(60_000);

      expect(mockRejoin).not.toHaveBeenCalled();
    });

    it('登録時に Ready なら監視しない', () => {
      manager.register('guild1', createEmitterConnection('ready') as any, player as any);

      jest.advanceTimersByTime(60_000);

      expect(mockRejoin).not.toHaveBeenCalled();
    });

    it('Ready から外れたら、そこから15秒で再接続する', () => {
      const connection = createEmitterConnection('ready');
      manager.register('guild1', connection as any, player as any);

      jest.advanceTimersByTime(100_000);
      changeStatus(connection, 'signalling');
      jest.advanceTimersByTime(14_999);
      expect(mockRejoin).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(mockRejoin).toHaveBeenCalledTimes(1);
    });

    it('Ready でない状態の間で遷移しても、最初に Ready でなくなった時点から数える', () => {
      // signalling ⇄ connecting を繰り返して Ready にならない場合も15秒で打ち切る
      const connection = createEmitterConnection('signalling');
      manager.register('guild1', connection as any, player as any);

      jest.advanceTimersByTime(10_000);
      changeStatus(connection, 'connecting');
      changeStatus(connection, 'signalling');
      jest.advanceTimersByTime(5_000);

      expect(mockRejoin).toHaveBeenCalledTimes(1);
    });

    it('再接続後の接続も Ready にならなければ再度再接続する', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

      jest.advanceTimersByTime(15_000);
      const second = lastRejoined();
      jest.advanceTimersByTime(15_000);

      expect(mockRejoin).toHaveBeenCalledTimes(2);
      expect(second.destroy).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith('ボイス接続 (guild1): 15秒以内に Ready にならないため再接続します (2/3)');
    });

    it('3回再接続しても Ready にならなければ、再接続をやめて退出する', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

      jest.advanceTimersByTime(15_000 * 3);
      expect(mockRejoin).toHaveBeenCalledTimes(3);
      const third = lastRejoined();

      jest.advanceTimersByTime(15_000);

      expect(mockRejoin).toHaveBeenCalledTimes(3);
      expect(third.destroy).toHaveBeenCalled();
      expect(player.stop).toHaveBeenCalled();
      expect(manager.has('guild1')).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith('ボイス接続 (guild1): 3回再接続しても Ready にならないため退出します');
    });

    it('再接続後に Ready になれば回数をリセットする', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);
      jest.advanceTimersByTime(15_000 * 2);
      const second = lastRejoined();
      changeStatus(second, 'ready');

      // しばらくして再び Ready でなくなった場合は1回目から数え直す
      jest.advanceTimersByTime(100_000);
      changeStatus(second, 'signalling');
      jest.advanceTimersByTime(15_000);

      expect(warnSpy).toHaveBeenLastCalledWith('ボイス接続 (guild1): 15秒以内に Ready にならないため再接続します (1/3)');
    });

    it('置き換えられた古い接続の状態変化は監視に影響しない', () => {
      const old = createEmitterConnection('signalling');
      manager.register('guild1', old as any, player as any);
      jest.advanceTimersByTime(15_000);
      const current = lastRejoined();

      // 古い接続が Ready になっても、現在の接続の監視は止まらない
      changeStatus(old, 'ready');
      jest.advanceTimersByTime(15_000);
      expect(mockRejoin).toHaveBeenCalledTimes(2);

      // 古い接続が Ready でなくなっても、現在の接続の監視は始まらない
      changeStatus(lastRejoined(), 'ready');
      changeStatus(current, 'signalling');
      jest.advanceTimersByTime(60_000);
      expect(mockRejoin).toHaveBeenCalledTimes(2);
    });

    it('置き換えられた古い接続が切断されても、現在の接続は破棄しない', async () => {
      const old = createEmitterConnection('signalling');
      manager.register('guild1', old as any, player as any);
      jest.advanceTimersByTime(15_000);
      changeStatus(lastRejoined(), 'ready');

      old.emit('disconnected');
      await jest.advanceTimersByTimeAsync(1);

      expect(manager.has('guild1')).toBe(true);
    });

    it('再接続で参加し直すのに失敗したらエラーログを出して退出する', () => {
      const error = new Error('ギルドが見つかりません');
      mockRejoin.mockImplementationOnce(() => { throw error; });
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

      jest.advanceTimersByTime(15_000);

      expect(errorSpy).toHaveBeenCalledWith('ボイス接続 (guild1): 再接続に失敗しました', error);
      expect(manager.has('guild1')).toBe(false);
    });

    it('参加先のチャンネルが分からない接続は再接続せずに退出する', () => {
      manager.register('guild1', createEmitterConnection('signalling', null) as any, player as any);

      jest.advanceTimersByTime(15_000);

      expect(mockRejoin).not.toHaveBeenCalled();
      expect(manager.has('guild1')).toBe(false);
    });

    it('remove した後は再接続しない', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

      manager.remove('guild1');
      jest.advanceTimersByTime(60_000);

      expect(mockRejoin).not.toHaveBeenCalled();
    });

    it('destroyAll した後は再接続しない', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);
      manager.register('guild2', createEmitterConnection('signalling') as any, createEmitterPlayer() as any);

      manager.destroyAll();
      jest.advanceTimersByTime(60_000);

      expect(mockRejoin).not.toHaveBeenCalled();
    });

    it('上書き登録した場合は古い接続の監視を止める', () => {
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);
      manager.register('guild1', createEmitterConnection('ready') as any, createEmitterPlayer() as any);

      jest.advanceTimersByTime(60_000);

      expect(mockRejoin).not.toHaveBeenCalled();
    });

    describe('退出理由の通知', () => {
      const RESUME_HINT = '読み上げを再開するには、ボイスチャンネルに入り直すか /join を実行してください。';

      it('再接続をあきらめて退出するときは、参加していたチャンネルに理由を知らせる', () => {
        manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

        jest.advanceTimersByTime(15_000 * 4);

        expect(mockNotifyLeave).toHaveBeenCalledTimes(1);
        expect(mockNotifyLeave).toHaveBeenCalledWith('guild1', 'channel1',
          `ボイスチャンネルへの接続が確立できない状態が続いたため、読み上げを停止して退出しました。${RESUME_HINT}`);
      });

      it('再接続の途中（上限に達する前）は知らせない', () => {
        manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

        jest.advanceTimersByTime(15_000 * 3);

        expect(mockNotifyLeave).not.toHaveBeenCalled();
      });

      it('参加し直すのに失敗して退出するときも理由を知らせる', () => {
        mockRejoin.mockImplementationOnce(() => { throw new Error('ギルドが見つかりません'); });
        manager.register('guild1', createEmitterConnection('signalling') as any, player as any);

        jest.advanceTimersByTime(15_000);

        expect(mockNotifyLeave).toHaveBeenCalledWith('guild1', 'channel1',
          `ボイスチャンネルへの再接続に失敗したため、読み上げを停止して退出しました。${RESUME_HINT}`);
      });

      it('切断から復帰できずに退出するときも理由を知らせる', async () => {
        const connection = createEmitterConnection('ready');
        manager.register('guild1', connection as any, player as any);

        connection.emit('disconnected');
        await jest.advanceTimersByTimeAsync(1);

        expect(manager.has('guild1')).toBe(false);
        expect(mockNotifyLeave).toHaveBeenCalledWith('guild1', 'channel1',
          `ボイスチャンネルから切断され、再接続できなかったため、読み上げを停止して退出しました。${RESUME_HINT}`);
      });

      it('置き換えられた古い接続が切断されても知らせない', async () => {
        const old = createEmitterConnection('signalling');
        manager.register('guild1', old as any, player as any);
        jest.advanceTimersByTime(15_000);
        changeStatus(lastRejoined(), 'ready');

        old.emit('disconnected');
        await jest.advanceTimersByTimeAsync(1);

        expect(mockNotifyLeave).not.toHaveBeenCalled();
      });

      it('参加先のチャンネルが分からない場合は知らせる先がないので知らせない', () => {
        manager.register('guild1', createEmitterConnection('signalling', null) as any, player as any);

        jest.advanceTimersByTime(15_000);

        expect(manager.has('guild1')).toBe(false);
        expect(mockNotifyLeave).not.toHaveBeenCalled();
      });

      it('全員が退出した場合などの通常の remove では知らせない', () => {
        manager.register('guild1', createEmitterConnection('ready') as any, player as any);

        manager.remove('guild1');

        expect(mockNotifyLeave).not.toHaveBeenCalled();
      });

      it('destroyAll（シャットダウン）では知らせない', () => {
        manager.register('guild1', createEmitterConnection('ready') as any, player as any);

        manager.destroyAll();

        expect(mockNotifyLeave).not.toHaveBeenCalled();
      });
    });

    it('再接続した接続にも状態のログを付ける', () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);
      jest.advanceTimersByTime(15_000);

      changeStatus(lastRejoined(), 'ready');

      expect(logSpy).toHaveBeenCalledWith('ボイス接続 (guild1): signalling → ready');
    });

    it('再接続してもプレイヤーのログは重複して出ない', () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      manager.register('guild1', createEmitterConnection('signalling') as any, player as any);
      jest.advanceTimersByTime(15_000 * 2);
      logSpy.mockClear();

      player.emit('stateChange', { status: 'playing' }, { status: 'autopaused' });

      expect(logSpy).toHaveBeenCalledTimes(1);
    });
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
