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

// 接続・プレイヤーの状態と error をログに出す。
// error に listener がないと EventEmitter が例外を投げてプロセスごと落ちるため、必ず listener を付ける
function attachLogging (guildId: string, connection: VoiceConnection, player: AudioPlayer): void {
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

interface ConnectionEntry {
  connection: VoiceConnection;
  player: AudioPlayer;
}

export class ConnectionManager {
  private entries = new Map<string, ConnectionEntry>();

  register (guildId: string, connection: VoiceConnection, player: AudioPlayer): void {
    const existing = this.entries.get(guildId);
    if (existing) {
      existing.connection.destroy();
    }
    this.entries.set(guildId, { connection, player });
    attachLogging(guildId, connection, player);

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        // 再接続を試みる（5秒以内に Connecting か Ready になることを期待）
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000)
        ]);
      } catch {
        // 再接続に失敗した場合、接続を破棄する
        this.remove(guildId);
      }
    });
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

  remove (guildId: string): void {
    const entry = this.entries.get(guildId);
    if (entry) {
      entry.player.stop();
      entry.connection.destroy();
      this.entries.delete(guildId);
    }
  }

  destroyAll (): void {
    for (const [, entry] of this.entries) {
      entry.player.stop();
      entry.connection.destroy();
    }
    this.entries.clear();
  }
}
