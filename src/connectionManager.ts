import {
  VoiceConnection,
  VoiceConnectionState,
  VoiceConnectionStatus,
  VoiceConnectionDisconnectReason,
  AudioPlayer,
  AudioPlayerState,
  AudioPlayerStatus,
  entersState
} from '@discordjs/voice';

function describeConnectionState (state: VoiceConnectionState): string {
  if (state.status !== VoiceConnectionStatus.Disconnected) {
    return state.status;
  }
  const reason = `reason=${VoiceConnectionDisconnectReason[state.reason]}`;
  const closeCode = 'closeCode' in state ? `, closeCode=${state.closeCode}` : '';
  return `${state.status} (${reason}${closeCode})`;
}

// Ready にならない接続を作り直すまでの待ち時間と、連続して作り直す回数の上限
// （Discord に拒否され続ける場合に参加し直しを繰り返さないため）
const READY_TIMEOUT_MS = 15_000;
const MAX_RECONNECT_ATTEMPTS = 3;

// 接続の状態と error をログに出す。
// error に listener がないと EventEmitter が例外を投げてプロセスごと落ちるため、必ず listener を付ける
function attachConnectionLogging (guildId: string, connection: VoiceConnection): void {
  connection.on('stateChange', (oldState, newState) => {
    if (oldState.status !== newState.status) {
      console.log(`ボイス接続 (${guildId}): ${oldState.status} → ${describeConnectionState(newState)}`);
    }
    // WebSocket が 4014 以外で閉じられると接続は signalling に戻るだけで、状態にクローズコードが残らない。
    // Discord に接続を拒否された理由を知るため、networking が作られるたびに close を監視する
    const oldNetworking = 'networking' in oldState ? oldState.networking : undefined;
    const newNetworking = 'networking' in newState ? newState.networking : undefined;
    if (newNetworking && newNetworking !== oldNetworking) {
      newNetworking.once('close', (code: number) => {
        console.log(`ボイス接続 (${guildId}): WebSocket が閉じられました (closeCode=${code})`);
      });
    }
  });
  connection.on('error', (error) => {
    console.error(`ボイス接続エラー (${guildId}):`, error);
  });
}

// プレイヤーの状態と error をログに出す（プレイヤーは再接続しても使い回すので、登録時に1度だけ付ける）
function attachPlayerLogging (guildId: string, player: AudioPlayer): void {
  // 通常の再生（idle / buffering / playing）は発言ごとに遷移してうるさいので、
  // 接続が Ready でないために起きる自動一時停止の出入りだけを出す
  player.on('stateChange', (oldState: AudioPlayerState, newState: AudioPlayerState) => {
    if (oldState.status !== newState.status &&
      (oldState.status === AudioPlayerStatus.AutoPaused || newState.status === AudioPlayerStatus.AutoPaused)) {
      console.log(`プレイヤー (${guildId}): ${oldState.status} → ${newState.status}`);
    }
  });
  player.on('error', (error) => {
    console.error(`再生エラー (${guildId}):`, error);
  });
}

// 接続の問題で退出するときにユーザーへ知らせる文面（突然いなくなると理由が分からないため）
const RESUME_HINT = '読み上げを再開するには、ボイスチャンネルに入り直すか /join を実行してください。';
const LEAVE_MESSAGES = {
  readyTimeout: `ボイスチャンネルへの接続が確立できない状態が続いたため、読み上げを停止して退出しました。${RESUME_HINT}`,
  rejoinFailed: `ボイスチャンネルへの再接続に失敗したため、読み上げを停止して退出しました。${RESUME_HINT}`,
  disconnected: `ボイスチャンネルから切断され、再接続できなかったため、読み上げを停止して退出しました。${RESUME_HINT}`
};

export interface ConnectionManagerOptions {
  // 同じギルド・チャンネルに参加し直して新しい接続を作る
  rejoin: (guildId: string, channelId: string) => VoiceConnection;
  // 接続の問題で退出したことを、参加していたチャンネルに知らせる
  notifyLeave: (guildId: string, channelId: string, message: string) => void;
}

interface ConnectionEntry {
  connection: VoiceConnection;
  player: AudioPlayer;
  readyTimer?: NodeJS.Timeout;
  reconnectAttempts: number;
}

export class ConnectionManager {
  private entries = new Map<string, ConnectionEntry>();
  private options: ConnectionManagerOptions;

  constructor (options: ConnectionManagerOptions) {
    this.options = options;
  }

  register (guildId: string, connection: VoiceConnection, player: AudioPlayer): void {
    const existing = this.entries.get(guildId);
    if (existing) {
      clearTimeout(existing.readyTimer);
      existing.connection.destroy();
    }
    const entry: ConnectionEntry = { connection, player, reconnectAttempts: 0 };
    this.entries.set(guildId, entry);
    attachPlayerLogging(guildId, player);
    this.watch(guildId, connection);
  }

  private watch (guildId: string, connection: VoiceConnection): void {
    attachConnectionLogging(guildId, connection);

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // 再接続を試みる（5秒以内に Connecting か Ready になることを期待）
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000)
        ]);
      } catch {
        // 再接続に失敗した場合、接続を破棄する（置き換え済みの古い接続なら何もしない）
        if (this.isCurrent(guildId, connection)) {
          this.leave(guildId, LEAVE_MESSAGES.disconnected);
        }
      }
    });

    // ライブラリによる参加のやり直しが Discord から応答されず signalling で止まることがあるため、
    // 一定時間 Ready にならなければ接続ごと作り直す
    connection.on('stateChange', (_oldState, newState) => this.onStatus(guildId, connection, newState.status));
    this.onStatus(guildId, connection, connection.state.status);
  }

  private isCurrent (guildId: string, connection: VoiceConnection): boolean {
    return this.entries.get(guildId)?.connection === connection;
  }

  private onStatus (guildId: string, connection: VoiceConnection, status: VoiceConnectionStatus): void {
    const entry = this.entries.get(guildId);
    if (!entry || entry.connection !== connection) {
      return;
    }
    if (status === VoiceConnectionStatus.Ready || status === VoiceConnectionStatus.Destroyed) {
      clearTimeout(entry.readyTimer);
      entry.readyTimer = undefined;
      if (status === VoiceConnectionStatus.Ready) {
        entry.reconnectAttempts = 0;
      }
      return;
    }
    // Ready でない状態の間で遷移しても数え直さない（signalling ⇄ connecting を繰り返す場合も打ち切るため）
    if (!entry.readyTimer) {
      entry.readyTimer = setTimeout(() => this.reconnect(guildId), READY_TIMEOUT_MS);
    }
  }

  private reconnect (guildId: string): void {
    const entry = this.entries.get(guildId);
    if (!entry) {
      return;
    }
    entry.readyTimer = undefined;

    if (entry.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.warn(`ボイス接続 (${guildId}): ${MAX_RECONNECT_ATTEMPTS}回再接続しても Ready にならないため退出します`);
      this.leave(guildId, LEAVE_MESSAGES.readyTimeout);
      return;
    }
    const channelId = entry.connection.joinConfig.channelId;
    if (channelId === null) {
      this.remove(guildId);
      return;
    }

    entry.reconnectAttempts++;
    console.warn(`ボイス接続 (${guildId}): ${READY_TIMEOUT_MS / 1000}秒以内に Ready にならないため再接続します (${entry.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`);
    // 破棄してから参加し直す（破棄前に参加すると既存の接続が返されるため）
    entry.connection.destroy();
    let connection: VoiceConnection;
    try {
      connection = this.options.rejoin(guildId, channelId);
    } catch (e) {
      console.error(`ボイス接続 (${guildId}): 再接続に失敗しました`, e);
      this.remove(guildId);
      this.options.notifyLeave(guildId, channelId, LEAVE_MESSAGES.rejoinFailed);
      return;
    }
    // 一時停止中の読み上げを再接続後にそのまま再生できるよう、プレイヤーは使い回す
    connection.subscribe(entry.player);
    entry.connection = connection;
    this.watch(guildId, connection);
  }

  getPlayer (guildId: string): AudioPlayer | undefined {
    return this.entries.get(guildId)?.player;
  }

  getChannelId (guildId: string): string | undefined {
    return this.entries.get(guildId)?.connection.joinConfig.channelId ?? undefined;
  }

  has (guildId: string): boolean {
    return this.entries.has(guildId);
  }

  // 接続の問題で退出し、参加していたチャンネルに理由を知らせる
  private leave (guildId: string, message: string): void {
    const channelId = this.getChannelId(guildId);
    this.remove(guildId);
    if (channelId !== undefined) {
      this.options.notifyLeave(guildId, channelId, message);
    }
  }

  remove (guildId: string): void {
    const entry = this.entries.get(guildId);
    if (entry) {
      clearTimeout(entry.readyTimer);
      entry.player.stop();
      entry.connection.destroy();
      this.entries.delete(guildId);
    }
  }

  destroyAll (): void {
    for (const [, entry] of this.entries) {
      clearTimeout(entry.readyTimer);
      entry.player.stop();
      entry.connection.destroy();
    }
    this.entries.clear();
  }
}
