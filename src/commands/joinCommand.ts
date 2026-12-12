import { SlashCommandBuilder, ChatInputCommandInteraction, ChannelType, VoiceChannel } from 'discord.js';
import { hasHumanMember } from '../voiceManager';

export interface JoinCommandDeps {
  isAllowed: (guildId: string, channelId: string) => boolean;
  getConnectedChannelId: (guildId: string) => string | undefined;
  leave: (guildId: string) => void;
  join: (channel: VoiceChannel) => void;
}

export function buildJoinCommand () {
  return new SlashCommandBuilder()
    .setName('join')
    .setDescription('このボイスチャンネルに参加（参加中なら接続し直す）');
}

export async function executeJoinCommand (
  interaction: ChatInputCommandInteraction,
  deps: JoinCommandDeps
): Promise<void> {
  const channel = interaction.channel;
  if (channel?.type !== ChannelType.GuildVoice) {
    await interaction.reply({ content: 'ボイスチャンネルのチャットでのみ使用できます', ephemeral: true });
    return;
  }
  const guildId = interaction.guildId!;

  if (!deps.isAllowed(guildId, channel.id)) {
    await interaction.reply({ content: 'このボイスチャンネルは読み上げの対象外です', ephemeral: true });
    return;
  }
  // 誰もいないチャンネルに参加しても、全員退出時の処理で即座に退出することになるため参加しない
  if (!hasHumanMember(channel)) {
    await interaction.reply({ content: 'ボイスチャンネルに誰もいないため参加しません', ephemeral: true });
    return;
  }

  // 同一ギルドで参加できるのは1チャンネルのみ
  const connectedChannelId = deps.getConnectedChannelId(guildId);
  if (connectedChannelId !== undefined && connectedChannelId !== channel.id) {
    await interaction.reply({ content: '別のボイスチャンネルで読み上げ中のため参加できません', ephemeral: true });
    return;
  }

  // 参加中のチャンネルで実行された場合は、接続が止まったときの復旧として接続ごと作り直す
  // （破棄してから参加しないと、既存の接続が返されて作り直されない）
  const rejoining = connectedChannelId === channel.id;
  try {
    if (rejoining) {
      deps.leave(guildId);
    }
    deps.join(channel);
  } catch (e) {
    console.error(`/join 参加エラー (${guildId}):`, e);
    await interaction.reply({ content: 'ボイスチャンネルへの参加に失敗しました', ephemeral: true });
    return;
  }
  await interaction.reply({ content: rejoining ? 'ボイスチャンネルに接続し直しました' : 'ボイスチャンネルに参加しました' });
}
