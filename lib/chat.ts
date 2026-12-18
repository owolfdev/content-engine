import type { Plan } from "@/lib/plan";

export type ChatClip = {
  id: string;
  link: string;
  image?: string;
  author?: string;
  sourcePage?: string;
  duration: number;
};

export type SelectedClip = {
  id: string;
  link: string;
  author?: string;
  sourcePage?: string;
  duration: number;
  image?: string;
};

export type ChatText = {
  id: string;
  role: "user" | "assistant";
  kind: "text";
  text: string;
};

export type ChatBrowser = {
  id: string;
  role: "assistant";
  kind: "browser";
  query: string;
  total: number;
  clips: ChatClip[];
  selected: string[];
  page?: number;
  perPage?: number;
  held?: boolean;
  remembered?: ChatClip[];
};

export type ChatPreview = {
  id: string;
  role: "assistant";
  kind: "preview";
  plan: Plan;
  editing?: boolean;
  prior?: Plan;
  proposedLine?: string;
};

export type ChatSettings = {
  id: string;
  role: "assistant";
  kind: "settings";
};

export type ChatMessage = ChatText | ChatBrowser | ChatPreview | ChatSettings;
