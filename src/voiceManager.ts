import { VoiceChannel } from 'discord.js';

// Bot 以外のメンバーがいるか
export function hasHumanMember (channel: VoiceChannel): boolean {
  return Array.from(channel.members.values()).some((m) => !m.user.bot);
}

export function shouldBotJoin (
  channel: VoiceChannel,
  botId: string
): boolean {
  const botPresent = channel.members.has(botId);
  return hasHumanMember(channel) && !botPresent;
}

export function shouldBotLeave (
  channel: VoiceChannel,
  botId: string
): boolean {
  const botPresent = channel.members.has(botId);
  if (!botPresent) {
    return false;
  }
  return !hasHumanMember(channel);
}
