import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Aperture, ArrowRight, LoaderCircle } from "lucide-react";
import { apiValidated } from "../shared/api";
import { loginResponseSchema } from "../shared/schema";
import { Button, ButtonAnchor } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Field } from "../components/ui/Field";
import { Notice } from "../components/ui/Notice";
import { takePasswordNotice } from "../shared/passwordNotice";
import { OAUTH_AUTHORIZE_SEARCH_KEY } from "../shared/oauth";

export function OIDCLoginPage() {
  const { pathname, search, hash } = useLocation();
  const signedOut = pathname === "/signed-out";
  const result = pathname === "/login" ? new URLSearchParams(search).get("oidc") : null;
  const fullReturn = pathname + search + hash;
  const preserveLongOAuth = pathname === "/oauth/authorize" && fullReturn.length > 512;
  const returnTo = preserveLongOAuth ? "/oauth/authorize" : fullReturn;
  const start = signedOut || result ? "/api/auth/oidc/start"
    : `/api/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`;
  const redirecting = useRef(false);
  useEffect(() => {
    if (signedOut || result || redirecting.current) return;
    if (preserveLongOAuth) {
      try {
        sessionStorage.setItem(OAUTH_AUTHORIZE_SEARCH_KEY, search);
      } catch {
        // Fall back to direct redirect.
      }
    }
    redirecting.current = true;
    window.location.replace(start);
  }, [preserveLongOAuth, result, search, signedOut, start]);
  return (
    <main className="login-page">
      <Card className="login-card">
        <div className="login-brand">
          <div className="brand-mark"><Aperture size={22} /></div>
          <span>Workbench</span>
        </div>
        <h1>{signedOut ? "已退出" : "登录"}</h1>
        {result && <Notice className="mt-4" tone="danger" title={result === "denied" ? "当前账号无访问权限" : "YPASS 登录失败"} />}
        <ButtonAnchor className="mt-6 w-full" href={start}>使用 YPASS 登录</ButtonAnchor>
      </Card>
    </main>
  );
}

export function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [notice] = useState(() => takePasswordNotice());
  const queryClient = useQueryClient();
  const login = useMutation({
    mutationFn: () => apiValidated("/api/auth/login", loginResponseSchema, { method: "POST", body: JSON.stringify({ username, password }) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["auth"] }),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    login.mutate();
  }
  return (
    <main className="login-page">
      <Card className="login-card">
        <div className="login-brand">
          <div className="brand-mark">
            <Aperture size={22} />
          </div>
          <span>Workbench</span>
        </div>
        <h1>登录</h1>
        {notice && <Notice className="mt-4" title={notice} />}
        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="用户名">
            <input
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
              maxLength={64}
            />
          </Field>
          <Field label="密码" error={login.isError ? login.error.message : undefined}>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </Field>
          <Button className="w-full" disabled={!username.trim() || !password || login.isPending}>
            {login.isPending ? <LoaderCircle size={16} className="animate-spin" /> : <ArrowRight size={16} />}
            {login.isPending ? "登录中…" : "登录"}
          </Button>
        </form>
      </Card>
    </main>
  );
}
