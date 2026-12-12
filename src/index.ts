import {
  Client,
  Events,
  GatewayIntentBits,
  ChannelType,
  VoiceChannel,
  Message,
  Guild,
  REST,
  Routes
} from 'discord.js';
import {
  joinVoiceChannel,
  VoiceConnection,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  entersState
} from '@discordjs/voice';
import { applySpeedFilter } from './audioSpeed';
import dotenv from 'dotenv';
import { loadConfig } from './config';
import { TtsClient } from './tts';
import { shouldBotJoin } from './voiceManager';
import { ConnectionManager } from './connectionManager';
import { withRetry } from './retry';
import { MessageQueue } from './messageQueue';
import { formatTtsMessage, resolveMentions, shouldSkipMessage } from './ttsFormatter';
import { loadChannelFilter } from './channelFilter';
import { createReloadableGuildDictionary, saveGuildDictionaryEntry, removeGuildDictionaryEntry } from './dictionary';
import { LastSpeakerTracker, SAME_SPEAKER_THRESHOLD_MS } from './lastSpeakerTracker';
import { createReloadableSpeakerConfig, TtsVoiceConfig, saveUserVoiceSetting, removeUserVoiceSetting } from './speakerConfig';
import { VoiceMemberLog } from './voiceMemberLog';
import { ConfigWatcher } from './configWatcher';
import { ChatClient } from './chatClient';
import { processImage } from './imageProcessor';
import { handleVoiceStateUpdate } from './voiceStateHandler';
import { handleImageSummary } from './imageHandler';
import { handleUrlSummary } from './urlHandler';
import { summaryReplyTracker } from './summaryReplyTracker';
import { createCommandRegistry } from './commands/registry';
import { AudioCache } from './audioCache';
import { Readable } from 'stream';
import * as path from 'path';

dotenv.config();

const config = loadConfig();
const ttsClient = new TtsClient({
  baseUrl: config.ttsBaseUrl,
  model: config.ttsModel,
  apiKey: config.ttsApiKey,
  voice: config.ttsVoice
});
const chatClient = new ChatClient({
  baseUrl: config.chatBaseUrl,
  model: config.chatModel,
  apiKey: config.chatApiKey
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

function joinVoice (guildId: string, channelId: string): VoiceConnection {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) {
    throw new Error(`ギルドが見つかりません: ${guildId}`);
  }
  return joinVoiceChannel({
    channelId,
    guildId,
    adapterCreator: guild.voiceAdapterCreator
  });
}

// 接続の問題で退出した理由を、ボイスチャンネルのテキストチャットに書き込む
function notifyLeave (guildId: string, channelId: string, message: string): void {
  const channel = client.channels.cache.get(channelId);
  if (channel?.type !== ChannelType.GuildVoice) {
    return;
  }
  console.log(`退出理由を投稿 (${guildId}): ${message}`);
  withRetry('退出理由の投稿エラー', () => channel.send(message));
}

// 一定時間 Ready にならない接続は、同じチャンネルに参加し直して作り直す
const connections = new ConnectionManager({ rejoin: joinVoice, notifyLeave });
const messageQueue = new MessageQueue<Readable>({
  consume: async (guildId, stream) => {
    const player = connections.getPlayer(guildId);
    if (!player) {
      stream.destroy();
      return;
    }

    const resource = createAudioResource(stream);
    player.play(resource);
    try {
      await entersState(player, AudioPlayerStatus.Idle, 30_000);
    } catch (e: unknown) {
      // entersState の AbortError はタイムアウトでのみ発生する。
      // 再生が始まらない（接続が Ready でなく autopaused のまま等）か終わらない場合なので、そのときの状態を出す
      if (e instanceof Error && e.name === 'AbortError') {
        console.warn(`TTS 再生タイムアウト (${guildId}): 30秒以内に再生が終わりませんでした (player=${player.state.status})`);
        return;
      }
      throw e;
    }
  },
  // 再生されずに破棄される音声は ffmpeg のプロセスごと止める
  discard: (stream) => stream.destroy()
});
const configDir = path.join(process.cwd(), 'config');
const channelFilter = loadChannelFilter(path.join(configDir, 'channels.yml'));
const dictionaryPath = path.join(configDir, 'dictionary.yml');
const guildDictionaryPath = path.join(configDir, 'dictionary-guild.yml');
const dictionary = createReloadableGuildDictionary(dictionaryPath, guildDictionaryPath);
const lastSpeakerTracker = new LastSpeakerTracker(SAME_SPEAKER_THRESHOLD_MS);
const speakerConfig = createReloadableSpeakerConfig(path.join(configDir, 'speakers.yml'));
const voiceMemberLog = new VoiceMemberLog(path.join(configDir, 'voice-members.log.yml'));
const audioCache = new AudioCache(path.join(process.cwd(), 'cache'));
const configWatcher = new ConfigWatcher(configDir);
configWatcher.on('dictionary.yml', () => dictionary.reloadGlobal());
configWatcher.on('dictionary-guild.yml', () => dictionary.reloadGuild());
configWatcher.on('speakers.yml', () => speakerConfig.reload());

async function createAudioStream (text: string, voiceOverrides: TtsVoiceConfig | undefined, speed: number): Promise<Readable> {
  const audioBuffer = await ttsClient.synthesize(text, voiceOverrides);
  return applySpeedFilter(audioBuffer, speed);
}

// cacheable: 状態変化通知のように同一内容が繰り返されるものだけキャッシュする
function enqueueTts (
  guildId: string,
  text: string,
  voiceOverrides?: TtsVoiceConfig,
  speed: number = config.ttsSpeed,
  cacheable = false
): void {
  if (!connections.has(guildId)) {
    return;
  }

  // 合成は MessageQueue の先読みにより、前の音声の再生中に開始される
  messageQueue.enqueue(guildId, async () => {
    console.log(`TTS: ${text}`);
    return cacheable
      ? await audioCache.load(
          { ...ttsClient.resolveVoice(voiceOverrides), text, speed },
          () => createAudioStream(text, voiceOverrides, speed)
        )
      : await createAudioStream(text, voiceOverrides, speed);
  }).catch((e: unknown) => {
    // 合成の失敗（リトライ上限到達）とキューからの破棄（上限超過・/queue-clear）のどちらもここに来る
    console.warn(`TTS スキップ (${guildId}) text="${text}": ${e instanceof Error ? e.message : e}`);
  });
}

function joinAndRegister (guild: Guild, channel: VoiceChannel): void {
  const connection = joinVoice(guild.id, channel.id);

  const player = createAudioPlayer();
  connection.subscribe(player);
  connections.register(guild.id, connection, player);

  console.log(`ボイスチャンネルに参加: ${channel.name} (${channel.id})`);

  for (const member of channel.members.values()) {
    if (!member.user.bot) {
      voiceMemberLog.record(guild.id, guild.name, member.id, member.displayName);
    }
  }
}

const speakersPath = path.join(configDir, 'speakers.yml');
const commandRegistry = createCommandRegistry(config.ttsBaseUrl, {
  getPlayer: (guildId) => connections.getPlayer(guildId),
  getQueueSize: (guildId) => messageQueue.size(guildId),
  clearQueue: (guildId) => messageQueue.clear(guildId),
  saveDictionaryEntry: async (guildId, from, to) => {
    await saveGuildDictionaryEntry(guildDictionaryPath, guildId, from, to);
    dictionary.reloadGuild();
  },
  removeDictionaryEntry: async (guildId, from) => {
    await removeGuildDictionaryEntry(guildDictionaryPath, guildId, from);
    dictionary.reloadGuild();
  },
  saveVoiceSetting: async (guildId, userId, voice, guildName, userName) => {
    await saveUserVoiceSetting(speakersPath, guildId, userId, voice, guildName, userName);
    speakerConfig.reload();
  },
  removeVoiceSetting: async (guildId, userId) => {
    await removeUserVoiceSetting(speakersPath, guildId, userId);
    speakerConfig.reload();
  },
  isChannelAllowed: (guildId, channelId) => channelFilter.isAllowed(guildId, channelId),
  getConnectedChannelId: (guildId) => connections.getChannelId(guildId),
  leaveChannel: (guildId) => connections.remove(guildId),
  joinChannel: (channel) => joinAndRegister(channel.guild, channel)
});

client.once(Events.ClientReady, async (c) => {
  console.log(`ログイン完了: ${c.user.tag}`);

  console.log(`参加ギルド数: ${c.guilds.cache.size}`);
  const rest = new REST().setToken(config.discordToken);

  c.guilds.cache.forEach(async (g) => {
    console.log(`  ギルド: ${g.name} (${g.id})`);

    await rest.put(Routes.applicationGuildCommands(c.user.id, g.id), { body: commandRegistry.commandBody });
    console.log(`  スラッシュコマンドを登録: ${g.name}`);

    // 起動時に既にユーザーがいるボイスチャンネルに参加
    for (const channel of g.channels.cache.values()) {
      if (channel.type !== ChannelType.GuildVoice) {
        continue;
      }
      if (connections.has(g.id)) {
        break;
      }
      if (!channelFilter.isAllowed(g.id, channel.id)) {
        continue;
      }
      if (!shouldBotJoin(channel as VoiceChannel, c.user.id)) {
        continue;
      }

      joinAndRegister(g, channel as VoiceChannel);
    }
  });
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  handleVoiceStateUpdate(oldState, newState, {
    botUserId: client.user!.id,
    defaultTtsModel: config.ttsModel,
    // 状態変化通知は同一内容が繰り返されるためキャッシュする
    enqueueTts: (guildId, text, voice) => enqueueTts(guildId, text, voice, config.ttsSpeed, true),
    joinChannel: (state) => joinAndRegister(state.guild, state.channel as VoiceChannel),
    recordMember: (guildId, guildName, memberId, displayName) => {
      voiceMemberLog.record(guildId, guildName, memberId, displayName);
    },
    connections,
    channelFilter,
    lastSpeakerTracker,
    speakerConfig,
    dictionary
  });
});

client.on(Events.InteractionCreate, (interaction) => {
  commandRegistry.handleInteraction(interaction);
});

client.on(Events.MessageCreate, async (message: Message) => {
  if (message.author.bot) {
    return;
  }
  if (!message.guild) {
    return;
  }

  if (message.channel.type !== ChannelType.GuildVoice) {
    return;
  }
  if (!connections.has(message.guild.id)) {
    return;
  }

  const botMember = message.guild.members.cache.get(client.user!.id);
  if (!botMember?.voice.channel) {
    return;
  }
  if (message.channel.id !== botMember.voice.channel.id) {
    return;
  }

  // スキップ記法のメッセージは読み上げも URL要約・画像概要も行わない
  if (shouldSkipMessage(message.content)) {
    return;
  }

  let imageCount = 0;
  let videoCount = 0;
  let hasSpoilerAttachment = false;
  for (const a of message.attachments.values()) {
    if (a.spoiler) {
      hasSpoilerAttachment = true;
    }
    if (a.contentType?.startsWith('image/')) {
      imageCount++;
    } else if (a.contentType?.startsWith('video/')) {
      videoCount++;
    }
  }
  // 画像・動画以外のスポイラー添付も伏せる必要があるため、件数が0でも渡す
  const attachments = (imageCount > 0 || videoCount > 0 || hasSpoilerAttachment)
    ? { image: imageCount, video: videoCount, spoiler: hasSpoilerAttachment }
    : undefined;

  const userMentions = new Map<string, { nickname: string | null; displayName: string }>();
  for (const [id, user] of message.mentions.users) {
    const member = message.guild.members.cache.get(id);
    userMentions.set(id, {
      nickname: member?.nickname ?? null,
      displayName: user.displayName
    });
  }
  const roleMentions = new Map<string, string>();
  for (const [id, role] of message.mentions.roles) {
    roleMentions.set(id, role.name);
  }
  const content = resolveMentions(message.content, userMentions, roleMentions);

  const skipName = lastSpeakerTracker.shouldSkipName(
    message.guild.id, message.author.id, Date.now()
  );
  // 自分自身への返信は「太郎、太郎へのリプライ」となり冗長なので読み上げない
  const repliedUser = message.mentions.repliedUser;
  const replyTo = (repliedUser && repliedUser.id !== message.author.id)
    ? {
        nickname: message.guild.members.cache.get(repliedUser.id)?.nickname ?? null,
        displayName: repliedUser.displayName
      }
    : undefined;
  const guildDict = dictionary.forGuild(message.guild.id);
  const ttsText = formatTtsMessage(content, {
    nickname: message.member?.nickname ?? null,
    displayName: message.author.displayName
  }, guildDict, attachments, skipName, replyTo);
  if (!ttsText) {
    return;
  }

  const userVoice = speakerConfig.resolve(message.guild.id, message.author.id);
  enqueueTts(message.guild.id, ttsText, userVoice);

  handleImageSummary(message, {
    chatMultiModal: config.chatMultiModal,
    imageCount,
    videoCount,
    userVoice,
    summarySpeed: config.ttsSummarySpeed,
    enqueueTts,
    processImage,
    describeImage: (dataUri) => chatClient.describeImage(dataUri)
  });

  handleUrlSummary(message, {
    chatMultiModal: config.chatMultiModal,
    userVoice,
    enqueueTts,
    summarySpeed: config.ttsSummarySpeed,
    summarizeUrl: (text) => chatClient.summarizeUrl(text),
    processImage,
    describeImage: (dataUri) => chatClient.describeImage(dataUri)
  });
});

// 元メッセージが削除されたら、それに紐付く要約・概要のリプライも削除する
client.on(Events.MessageDelete, (message) => {
  if (message.guildId) {
    summaryReplyTracker.handleDelete(message.guildId, message.id);
  }
});

// graceful shutdown
let shuttingDown = false;
async function shutdown () {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log('シャットダウン中...');
  configWatcher.close();
  connections.destroyAll();
  // ボイス切断パケットが送信されるまで待機
  await new Promise((resolve) => setTimeout(resolve, 500));
  client.destroy();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

client.login(config.discordToken);
