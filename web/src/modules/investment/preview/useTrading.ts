import { useEffect, useState } from "react";
import { z } from "zod";
import Broker from "../../../../../internal/modules/investment/chart/broker.js";
import { SchwabStream } from "../../../../../internal/modules/investment/chart/stream.js";
import { loadPreferences } from "../../../../../internal/modules/investment/chart/preferences.js";
import { errorMessage, type SaveIssue } from "./queries";
import { tradingAccountsSchema, tradingSnapshotSchema, type TradingAccount, type TradingSnapshot } from "./tradingSchema";

export type TradingState = { broker: Broker; accounts: TradingAccount[]; account: string; connected: boolean };
export type TradingController = ReturnType<typeof useTrading>;

export function useTrading(enabled = true) {
  const [state, setState] = useState<TradingState>();
  const [snapshot, setSnapshot] = useState<TradingSnapshot>();
  const [error, setError] = useState("");
  const [issue, setIssue] = useState<SaveIssue | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [store, setStore] = useState<Awaited<ReturnType<typeof loadPreferences>>>();

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let stream: SchwabStream | undefined;
    let broker: Broker | undefined;
    let preferences: Awaited<ReturnType<typeof loadPreferences>> | undefined;
    let connected = false;
    const report = (failure: unknown) => { if (active) setError(errorMessage(failure)); };
    const refreshAccounts = () => {
      const source = broker;
      if (!active || !source) return;
      void source.accountsMetainfo().then(raw => {
        if (!active || !connected) return;
        const accounts = tradingAccountsSchema.parse(raw);
        setState({ broker: source, accounts, account: source.currentAccount(), connected });
      }).catch(report);
    };
    void loadPreferences({ name: "account", report: item => { if (active) setIssue(item); } }).then(result => {
      if (!active) return;
      preferences = result;
      setStore(result);
      const preferred = z.string().nullish().parse(result.get("account")) ?? "";
      const events = new EventTarget();
      broker = new Broker({
        connectionStatusUpdate(status) {
          if (!active) return;
          connected = status === 1;
          if (connected) refreshAccounts();
          else setState(current => current && { ...current, connected: false });
        },
        currentAccountUpdate: refreshAccounts,
        ordersFullUpdate() {},
        positionsFullUpdate() {},
        orderUpdate() {},
        showNotification(_title, message) { report(new Error(message)); },
      }, {
        events, preferredAccount: preferred,
        onAccountChanged(account) {
          setSnapshot(undefined);
          preferences?.set("account", account);
        },
        onSnapshot(raw) {
          if (!active) return;
          const parsed = tradingSnapshotSchema.safeParse(raw);
          if (parsed.success) {
            setSnapshot(parsed.data);
            setError("");
          } else report(new Error("交易账户快照格式无效"));
        },
      });
      stream = new SchwabStream({ events });
    }).catch(report);

    const stop = () => {
      active = false;
      broker?.destroy();
      stream?.close();
    };
    const lost = () => { preferences?.discard(); stop(); };
    window.addEventListener("terminal:identity-lost", lost);
    return () => {
      stop();
      preferences?.leave();
      window.removeEventListener("terminal:identity-lost", lost);
      setState(undefined);
      setSnapshot(undefined);
      setStore(undefined);
      setError("");
      setIssue(null);
    };
  }, [enabled, attempt]);

  function reload() {
    store?.discard();
    setStore(undefined);
    setState(undefined);
    setSnapshot(undefined);
    setError("");
    setIssue(null);
    setAttempt(value => value + 1);
  }

  function choose(account: string) {
    state?.broker.setCurrentAccount(account);
    if (state) setState({ ...state, account });
    setError("");
  }

  return {
    state: enabled ? state : undefined,
    snapshot: enabled && snapshot && snapshot.account === state?.account ? snapshot : undefined,
    error: enabled ? error : "",
    issue: enabled ? issue : null,
    reload,
    choose,
    retry: () => void store?.retry(),
  };
}
