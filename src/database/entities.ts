import { Article } from '../modules/articles/article.entity.js';
import { ChatMessage } from '../modules/chat/chat-message.entity.js';
import { Conversation } from '../modules/chat/conversation.entity.js';
import { SyncJob } from '../modules/sync/sync-job.entity.js';

/** Every table of the app. Registered once here so the schema never depends on which modules are loaded. */
export const ENTITIES = [Article, SyncJob, Conversation, ChatMessage];
