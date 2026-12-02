// The words for failures the API never answered (no connection, a proxy's
// error page). HttpService isn't a component, so components/http-messages.tsx
// hands it these in the page's language; English until then.
export interface HttpMessages {
  network: string;
  server: string;
}

let messages: HttpMessages = {
  network: "Can't reach the server. Check your connection and try again.",
  server: "Something went wrong. Please try again.",
};

export function setHttpMessages(next: HttpMessages): void {
  messages = next;
}

export function httpMessages(): HttpMessages {
  return messages;
}
