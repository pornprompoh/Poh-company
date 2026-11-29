export {
  ChatFeedPanel,
  type ChatFeedPanelProps,
} from '@/features/chat-feed/chat-feed-panel';
export {
  ChatMessageItem,
  type ChatMessageItemProps,
} from '@/features/chat-feed/chat-message-item';
export {
  DeleteProjectDialog,
  type DeleteProjectDialogProps,
} from '@/features/chat-feed/delete-project-dialog';
export {
  deleteProjectPermanently,
  getProjectDeletionImpact,
  isConfirmationNameMatched,
  PROJECT_SCREENSHOTS_BUCKET,
  type DeleteProjectResult,
  type ProjectDeletionImpact,
} from '@/features/chat-feed/delete-project.service';
export {
  ProjectPromptBar,
  type ProjectPromptBarProps,
  type PromptBarMode,
} from '@/features/chat-feed/project-prompt-bar';
export {
  PromptResizeHandle,
  type PromptResizeHandleProps,
} from '@/features/chat-feed/prompt-resize-handle';
export {
  DEFAULT_PROMPT_HEIGHT_PX,
  MAX_FEED_RATIO,
  MIN_PROMPT_HEIGHT_PX,
  PROMPT_HEIGHT_STORAGE_KEY,
  computeMaxPromptHeightPx,
  useResizablePrompt,
  type UseResizablePromptOptions,
  type UseResizablePromptResult,
} from '@/features/chat-feed/use-resizable-prompt';
export {
  QueueStatusPill,
  type QueueStatusPillProps,
} from '@/features/chat-feed/queue-status-pill';
export {
  useCompanyProjects,
  type CreateProjectInput,
  type SubmitRevisionInput,
  type UseCompanyProjectsResult,
} from '@/features/chat-feed/use-company-projects';
export {
  useProjectMessages,
  type UseProjectMessagesResult,
} from '@/features/chat-feed/use-project-messages';
