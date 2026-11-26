declare module "*chart/broker.js" {
  type Order = import("./tradingSchema").OrderInput;
  type OrderCheck = (original: unknown) => void;

  export default class Broker {
    constructor(host: {
      connectionStatusUpdate(status: number): void;
      currentAccountUpdate(): void;
      ordersFullUpdate(): void;
      positionsFullUpdate(): void;
      orderUpdate(): void;
      showNotification(title: string, message: string): void;
    }, options: {
      events: EventTarget;
      preferredAccount: string;
      onAccountChanged(account: string): void;
      onSnapshot(snapshot: unknown): void;
    });
    accountsMetainfo(): Promise<unknown>;
    setCurrentAccount(account: string): void;
    currentAccount(): string;
    refresh(): void;
    destroy(): void;
    orderForReview(account: string, id: string, signal: AbortSignal): Promise<unknown>;
    placeOrder(order: Order, account: string): Promise<{ orderId?: string }>;
    modifyOrder(order: Order & { id: string }, account: string, check: OrderCheck): Promise<{ orderId?: string }>;
    cancelOrder(id: string, account: string, check: OrderCheck): Promise<{ orderId: string }>;
    executions(symbol: string, account: string, signal: AbortSignal): Promise<unknown>;
  }
}

declare module "*chart/broker-models.js" {
  type Order = import("./tradingSchema").OrderInput;
  export function buildOrder(order: Order, original?: unknown): unknown;
}

declare module "*chart/stream.js" {
  export class SchwabStream {
    constructor(options: { events: EventTarget });
    close(): void;
  }
}
