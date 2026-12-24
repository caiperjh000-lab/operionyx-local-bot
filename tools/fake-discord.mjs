// 시험용 가짜 discord.js. 봇을 진짜 디스코드 없이 끝까지 돌려 볼 때 쓴다 (test/discord-glue.test.js).
// 봇을 복사해 둔 폴더의 node_modules/discord.js/index.js 자리에 놓으면 봇이 이것을 불러 쓴다. 인터넷을 쓰지 않는다.
// 만들어진 클라이언트는 globalThis.fakeDiscord.client에, 봇이 올린 상태 글은 globalThis.fakeDiscord.presence에 남는다.
import { EventEmitter } from "node:events";

const shared = (globalThis.fakeDiscord ??= { channels: {}, presence: [] });

export const GatewayIntentBits = { Guilds: 1, GuildMessages: 2, MessageContent: 4, DirectMessages: 8 };
export const Partials = { Channel: 1 };
export const Events = { ClientReady: "ready", MessageCreate: "messageCreate", InteractionCreate: "interactionCreate", Error: "error", ShardReady: "shardReady" };
export const ChannelType = { DM: 1, GuildText: 0 };
export const ButtonStyle = { Success: 3, Danger: 4 };
export const ComponentType = { Button: 2 };
export const MessageFlags = { Ephemeral: 64 };
export const TextInputStyle = { Short: 1 };
export const PermissionFlagsBits = { EmbedLinks: 1n };
export const ActivityType = { Custom: 4 };
class Builder {}
export { Builder as ActionRowBuilder, Builder as ButtonBuilder, Builder as ModalBuilder, Builder as TextInputBuilder };

export class Client extends EventEmitter {
  constructor() {
    super();
    this.user = { id: "999", tag: "가짜봇#0001", setPresence: (p) => void shared.presence.push({ t: Date.now(), text: p.activities[0].state }) };
    this.application = { commands: { set: async (list) => ({ size: list.length }) } };
    this.channels = { fetch: async (id) => shared.channels[id] };
    shared.client = this;
  }
  async login() {
    setTimeout(() => this.emit("ready", this), 0);
  }
  isReady() {
    return true;
  }
  async destroy() {}
}
