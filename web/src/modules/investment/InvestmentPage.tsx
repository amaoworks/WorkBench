import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router-dom";
import { Button, ButtonLink } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { PageHeader } from "../../components/ui/PageHeader";
import { Skeleton } from "../../components/ui/States";
import { useAIWorkspace } from "../../shared/aiWorkspace";
import { ThemeContext, type Theme } from "../../shared/theme";
import { refreshSchwabToken, useMarketDataStatus, useRefreshInvestment, useSchwabSettings } from "./queries";
import { SCHWAB_LOGIN_PATH } from "./schwabLogin";
import { useIsAdmin } from "../../shared/auth";
import { moduleQueryKey } from "../../shared/queryKeys";
import { chartSymbolCode } from "./schema";

export default function InvestmentPage() {
  const [searchParams] = useSearchParams();
  if (searchParams.get("tab") === "monitor") {
    const next = new URLSearchParams(searchParams);
    next.delete("tab");
    next.delete("view");
    const query = next.toString();
    return <Navigate to={`/investment/monitor${query ? `?${query}` : ""}`} replace />;
  }
  return <InvestmentChart />;
}

function InvestmentChart() {
  const isAdmin = useIsAdmin();
  const market = useMarketDataStatus();
  const provider = market.data?.provider;
  const connected = market.data?.schwabConnected === true;
  const reauthorizationRequired = market.data?.reauthorizationRequired === true;
  const schwab = useSchwabSettings(provider === "none" || connected);
  const refresh = useRefreshInvestment();
  const retry = useMutation({
    mutationFn: refreshSchwabToken,
    onSettled: refresh,
  });
  const [searchParams] = useSearchParams();
  const symbol = chartSymbolCode(searchParams.get("symbol") ?? "") || undefined;
  const theme = useContext(ThemeContext);
  const [activeSymbol, setActiveSymbol] = useState("");
  const setPageContext = useAIWorkspace()?.setPageContext;
  useLayoutEffect(() => {
    // The URL seeds the terminal once. Only its live selection belongs in the chat context.
    const route = activeSymbol ? "/investment?" + new URLSearchParams({ symbol: activeSymbol }) : "/investment";
    const label = activeSymbol ? `投资 · 图表 · ${activeSymbol}` : "投资 · 图表";
    setPageContext?.({ route, label: new TextEncoder().encode(label).length <= 200 ? label : "投资 · 图表" });
    return () => setPageContext?.(undefined);
  }, [activeSymbol, setPageContext]);

  const login = schwab.data?.configured && (
    <Button
      size="sm"
      onClick={() => {
        window.location.href = SCHWAB_LOGIN_PATH;
      }}
    >
      登录 Schwab
    </Button>
  );
  const schwabErrorBanner =
    connected && schwab.data?.lastError ? (
      <Notice
        tone="danger"
        title="Schwab 连接异常"
        action={
          <Button variant="secondary" size="sm" disabled={retry.isPending} onClick={() => retry.mutate()}>
            {retry.isPending ? "重试中…" : "重试连接"}
          </Button>
        }
      >
        {schwab.data.lastError}
      </Notice>
    ) : null;
  const futuReauthBanner =
    provider === "futu" && reauthorizationRequired ? (
      <Notice
        tone="warning"
        title="Schwab 授权已失效"
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              window.location.href = SCHWAB_LOGIN_PATH;
            }}
          >
            重新授权
          </Button>
        }
      >
        已切换富途看盘，交易暂停
      </Notice>
    ) : null;
  const hasBanners = Boolean(futuReauthBanner || schwabErrorBanner);
  const showTerminal = provider === "schwab" || provider === "futu";

  if (!showTerminal) {
    return (
      <div className="page">
        <PageHeader title="投资" />
        <section className="investment-gate" aria-label="投资终端">
          {market.isPending && <Skeleton className="h-64 w-full" />}
          {market.isError && (
            <Notice
              tone="danger"
              title="行情配置加载失败"
              action={
                <Button variant="secondary" size="sm" onClick={() => market.refetch()}>
                  重试
                </Button>
              }
            >
              {market.error.message}
            </Notice>
          )}
          {provider === "none" && reauthorizationRequired && (
            <Notice
              tone="warning"
              title="Schwab 授权已失效"
              action={
                <Button
                  size="sm"
                  onClick={() => {
                    window.location.href = SCHWAB_LOGIN_PATH;
                  }}
                >
                  重新授权
                </Button>
              }
            />
          )}
          {provider === "none" && !reauthorizationRequired && (
            <Notice
              title="暂无行情源"
              action={
                <>
                  <ButtonLink
                    variant="secondary"
                    size="sm"
                    to={isAdmin ? "/admin/settings?tab=modules&module=investment" : "/settings?tab=modules&module=investment"}
                  >
                    {isAdmin ? "后台设置" : "券商连接"}
                  </ButtonLink>
                  {login}
                </>
              }
            />
          )}
        </section>
      </div>
    );
  }

  return (
    <div data-full-bleed="">
      <h1 className="sr-only">投资</h1>
      <section className="investment-view" aria-label="投资终端">
        <InvestmentTerminal key={JSON.stringify([provider, symbol])} theme={theme} symbol={symbol} onSymbolChange={setActiveSymbol} />
        {hasBanners && (
          <div className="investment-banner space-y-2">
            {futuReauthBanner}
            {schwabErrorBanner}
          </div>
        )}
      </section>
    </div>
  );
}

const TERMINAL_SLOW_MS = 20_000;
const TERMINAL_STALL_MS = 90_000;
type TerminalLoad = "loading" | "slow" | "stalled" | "ready" | "failed";

function InvestmentTerminal({ theme, symbol, onSymbolChange }: {
  theme: Theme; symbol?: string; onSymbolChange: (symbol: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const client = useQueryClient();
  const ai = useAIWorkspace();
  const themeRef = useRef(theme);
  const aiStateRef = useRef({ showTrigger: false, open: false, busy: false });
  const [src] = useState(() => {
    const params = new URLSearchParams({ theme });
    if (symbol) params.set("symbol", symbol);
    return "/investment/terminal?" + params;
  });
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<TerminalLoad>("loading");
  const heardFromTerminal = useRef(false);
  const lastProgress = useRef(0);

  useLayoutEffect(() => () => onSymbolChange(""), [attempt, onSymbolChange]);

  useEffect(() => {
    themeRef.current = theme;
    frame.current?.contentWindow?.postMessage({ type: "workbench.theme", theme }, window.location.origin);
  }, [theme]);

  useEffect(() => {
    const next = {
      showTrigger: Boolean(ai && !ai.mobile),
      open: Boolean(ai?.open),
      busy: Boolean(ai?.busy),
    };
    aiStateRef.current = next;
    frame.current?.contentWindow?.postMessage({ type: "workbench.ai-state", ...next }, window.location.origin);
  }, [ai]);

  useEffect(() => {
    heardFromTerminal.current = false;
    lastProgress.current = Date.now();
    const timer = window.setInterval(() => {
      setLoad((current) => {
        if (current === "ready" || current === "failed" || current === "stalled") return current;
        const idle = Date.now() - lastProgress.current;
        if (idle >= TERMINAL_STALL_MS) return "stalled";
        if (!heardFromTerminal.current && idle >= TERMINAL_SLOW_MS) return "slow";
        return current;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [attempt]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      const type: unknown = event.data?.type;
      if (type === "workbench.terminal.symbol") {
        onSymbolChange(typeof event.data.symbol === "string" ? chartSymbolCode(event.data.symbol) : "");
        return;
      }
      if (type === "workbench.terminal.toggle-ai") {
        window.dispatchEvent(new Event("workbench:toggle-ai"));
        return;
      }
      if (type === "workbench.terminal.ai-sync") {
        frame.current?.contentWindow?.postMessage(
          { type: "workbench.ai-state", ...aiStateRef.current },
          window.location.origin,
        );
        return;
      }
      if (type === "workbench.terminal.progress" || type === "workbench.terminal.slow") {
        heardFromTerminal.current = true;
        if (type === "workbench.terminal.progress") lastProgress.current = Date.now();
        setLoad((current) => (current === "slow" ? "loading" : current));
        return;
      }
      if (type === "workbench.terminal.ready") {
        setLoad("ready");
        return;
      }
      if (type === "workbench.terminal.failed") {
        heardFromTerminal.current = true;
        setLoad("failed");
        return;
      }
      if (type !== "workbench.schwab.status_changed" && type !== "workbench.market-data.status_changed") return;
      void client.invalidateQueries({ queryKey: moduleQueryKey("investment", "market-data") });
      void client.invalidateQueries({ queryKey: moduleQueryKey("investment", "schwab") });
      void client.invalidateQueries({ queryKey: moduleQueryKey("investment", "widget") });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [client, onSymbolChange]);

  return (
    <div className="investment-terminal-shell">
      <iframe
        key={attempt}
        ref={frame}
        data-ai-host=""
        title="投资终端"
        className="investment-terminal"
        allowFullScreen
        src={src}
        onLoad={() => {
          frame.current?.contentWindow?.postMessage({ type: "workbench.theme", theme: themeRef.current }, window.location.origin);
          frame.current?.contentWindow?.postMessage(
            { type: "workbench.ai-state", ...aiStateRef.current },
            window.location.origin,
          );
        }}
      />
      {(load === "slow" || load === "stalled") && (
        <div className="investment-terminal-cover" role={load === "stalled" ? "alert" : "status"}>
          <strong>{load === "stalled" ? "图表加载失败" : "加载中…"}</strong>
          <Button
            variant={load === "stalled" ? "primary" : "secondary"}
            size="sm"
            onClick={() => {
              setLoad("loading");
              setAttempt((value) => value + 1);
            }}
          >
            重新加载
          </Button>
        </div>
      )}
    </div>
  );
}
