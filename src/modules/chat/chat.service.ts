import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { Env } from '../../config/env.js';
import { Article } from '../articles/article.entity.js';
import { ChatMessage, ChatRole, type ChatSource } from './chat-message.entity.js';
import { Conversation } from './conversation.entity.js';
import { AiService, type Citation } from './ai.service.js';
import { OPTIBOT_SYSTEM_PROMPT } from './prompts.js';

export const MAX_SOURCES = 3;
const ARTICLE_URL_RE = /Article URL:\s*(https?:\/\/[^\s)>\]]+)/gi;

export interface ChatReply {
  conversationId: string;
  answer: string;
  sources: ChatSource[];
}

export interface ConversationSummary {
  id: string;
  preview: string | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ChatService {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly ai: AiService,
    @InjectRepository(Conversation) private readonly conversations: Repository<Conversation>,
    @InjectRepository(ChatMessage) private readonly messages: Repository<ChatMessage>,
    @InjectRepository(Article) private readonly articles: Repository<Article>,
  ) {}

  async sendMessage(conversationId: string | null | undefined, message: string): Promise<ChatReply> {
    const existing = conversationId ? await this.conversations.findOneBy({ id: conversationId }) : null;
    if (conversationId && !existing) throw new NotFoundException(`Conversation ${conversationId} not found`);

    const history = existing ? await this.recentHistory(existing.id) : [];
    const { text, citations } = await this.ai.ask({ instructions: OPTIBOT_SYSTEM_PROMPT, history, message });
    const sources = await this.resolveSources(text, citations);

    // persist only after the model answered, so a failed call leaves no dangling messages
    const conversation = existing ?? (await this.conversations.save(this.conversations.create()));
    const userAt = new Date();
    await this.messages.save([
      this.messages.create({ conversationId: conversation.id, role: ChatRole.User, content: message, sources: [], createdAt: userAt }),
      this.messages.create({
        conversationId: conversation.id,
        role: ChatRole.Assistant,
        content: text,
        sources,
        createdAt: new Date(userAt.getTime() + 1),
      }),
    ]);
    await this.conversations.update({ id: conversation.id }, { updatedAt: new Date() });

    return { conversationId: conversation.id, answer: text, sources };
  }

  async getConversation(id: string): Promise<Conversation & { messages: ChatMessage[] }> {
    const conversation = await this.conversations.findOneBy({ id });
    if (!conversation) throw new NotFoundException(`Conversation ${id} not found`);
    const messages = await this.messages.find({ where: { conversationId: id }, order: { createdAt: 'ASC' } });
    return Object.assign(conversation, { messages });
  }

  async listConversations(): Promise<ConversationSummary[]> {
    const limit = this.config.get('CHAT_CONVERSATIONS_LIMIT', { infer: true });
    const conversations = await this.conversations.find({ order: { updatedAt: 'DESC' }, take: limit });
    if (conversations.length === 0) return [];
    const firstMessages = await this.messages.find({
      where: { conversationId: In(conversations.map((c) => c.id)), role: ChatRole.User },
      order: { createdAt: 'ASC' },
    });
    const preview = new Map<string, string>();
    for (const m of firstMessages) if (!preview.has(m.conversationId)) preview.set(m.conversationId, m.content);
    return conversations.map((c) => ({
      id: c.id,
      preview: preview.get(c.id)?.slice(0, 120) ?? null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
  }

  private async recentHistory(conversationId: string) {
    const limit = this.config.get('CHAT_HISTORY_LIMIT', { infer: true });
    if (limit === 0) return [];
    const recent = await this.messages.find({ where: { conversationId }, order: { createdAt: 'DESC' }, take: limit });
    return recent.reverse().map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  }

  /**
   * Map the model's file citations (and any "Article URL:" lines in the text) to our articles,
   * so the UI can show titles and links. At most MAX_SOURCES, in citation order.
   */
  async resolveSources(answer: string, citations: Citation[]): Promise<ChatSource[]> {
    const sources = new Map<string, ChatSource>();
    const add = (title: string, url: string) => {
      if (sources.size < MAX_SOURCES && !sources.has(url)) sources.set(url, { title, url });
    };

    const fileIds = citations.map((c) => c.fileId);
    const filenames = citations.map((c) => c.filename).filter(Boolean);
    const byFileId = new Map<string, Article>();
    const byFilename = new Map<string, Article>();
    if (fileIds.length || filenames.length) {
      const found = await this.articles.find({
        where: [
          ...(fileIds.length ? [{ vectorFileId: In(fileIds) }] : []),
          ...(filenames.length ? [{ markdownPath: In(filenames) }] : []),
        ],
      });
      for (const a of found) {
        if (a.vectorFileId) byFileId.set(a.vectorFileId, a);
        byFilename.set(a.markdownPath, a);
      }
    }
    for (const c of citations) {
      const a = byFileId.get(c.fileId) ?? byFilename.get(c.filename);
      if (a) add(a.title, a.url);
    }

    const urls = [...answer.matchAll(ARTICLE_URL_RE)].map((m) => m[1].replace(/[.,;:!?]+$/, ''));
    const unknown = urls.filter((u) => !sources.has(u));
    if (unknown.length && sources.size < MAX_SOURCES) {
      const known = new Map((await this.articles.find({ where: { url: In(unknown) } })).map((a) => [a.url, a]));
      for (const u of unknown) add(known.get(u)?.title ?? u, u);
    }
    return [...sources.values()];
  }
}
