import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorText, type Me, type StayDto } from './api';
import { CheckPage } from './CheckPage';
import { deleteAllKeys, deleteKey, loadKey, newKey, openJson, purgeKeys, requestPersistence, saveKey, sealJson, setVaultOwner } from './crypto';
import { go, useHashRoute } from './hooks';
import { addDays, formatYmd, nights, remainingText, todayIn } from './logic';
import { StayPage } from './StayPage';

interface Provider {
  id: string;
  label: string;
}

export function App() {
  const route = useHashRoute();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    api
      .me()
      .then((user) => {
        setVaultOwner(user.vaultId);
        setMe(user);
      })
      .catch((e) => {
        setMe(null);
        if (!(e instanceof ApiError && e.status === 401)) setAuthError(errorText(e));
      });
  }, []);

  if (me === undefined) return <div className="center muted">読み込み中…</div>;
  if (me === null) return <Login error={authError} />;

  const [section, stayId, sub] = route;
  return (
    <div className="app">
      {section === 's' && stayId ? (
        sub === 'check' ? (
          <CheckPage key={stayId} stayId={stayId} />
        ) : (
          <StayPage key={stayId} stayId={stayId} me={me} />
        )
      ) : (
        <Home me={me} />
      )}
    </div>
  );
}

function Login({ error }: { error: string | null }) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providerError, setProviderError] = useState<string | null>(null);
  useEffect(() => {
    fetch('/auth-providers.json', { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error('ログイン設定を取得できませんでした。画面を再読み込みしてください。');
        return r.json();
      })
      .then((j: { providers: Provider[] }) => setProviders(j.providers))
      .catch((e) => setProviderError(errorText(e)));
  }, []);
  return (
    <div className="app login">
      <h1>忘れ物チェック</h1>
      <p>部屋で撮った写真から忘れ物チェックリストを作り、出発時に写真と見比べて確認します。</p>
      <ul className="bullets">
        <li>写真と項目名はこの端末で暗号化してから保存します。サーバーには復号鍵を送信しません。</li>
        <li>チェックアウト日の終わりに閲覧できなくなり、保存データは順次削除されます。</li>
      </ul>
      {error && (
        <p className="error">
          {error} <a href="/.auth/logout?post_logout_redirect_uri=/">別のアカウントでログイン</a>
        </p>
      )}
      <div className="stack">
        {providerError && <p className="error">{providerError}</p>}
        {providers.map((p) => (
          <a key={p.id} className={`btn btn-provider btn-${p.id}`} href={`/.auth/login/${p.id}?post_login_redirect_uri=/`}>
            {p.label} でログイン
          </a>
        ))}
      </div>
    </div>
  );
}

interface StayRow {
  stay: StayDto;
  title: string | null;
}

function Home({ me }: { me: Me }) {
  const [rows, setRows] = useState<StayRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      const { stays } = await api.stays();
      await purgeKeys(new Set(stays.map((s) => s.id)));
      const out: StayRow[] = [];
      for (const s of stays) {
        const key = await loadKey(s.id);
        let title: string | null = null;
        if (key) title = await openJson<string>(key, 'title', s.title).catch(() => null);
        out.push({ stay: s, title });
      }
      setRows(out);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const deleteAll = async () => {
    if (!confirm('すべての滞在・写真・チェックリストを削除します。元に戻せません。よろしいですか？')) return;
    try {
      await deleteAllKeys();
      await api.deleteAll();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <>
      <header className="bar">
        <h1>忘れ物チェック</h1>
        <a className="small" href="/.auth/logout?post_logout_redirect_uri=/">
          ログアウト
        </a>
      </header>
      <p className="muted small">{me.name} でログイン中</p>
      {error && <p className="error">{error}</p>}

      {creating ? (
        <NewStay
          onCancel={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            go(`/s/${id}`);
          }}
        />
      ) : (
        <button className="btn btn-primary" onClick={() => setCreating(true)}>
          ＋ 新しい滞在を登録
        </button>
      )}

      <h2>滞在</h2>
      {rows === null ? (
        <p className="muted">読み込み中…</p>
      ) : rows.length === 0 ? (
        <p className="muted">登録されている滞在はありません。</p>
      ) : (
        <ul className="cards">
          {rows.map(({ stay, title }) => (
            <li key={stay.id} className="card" onClick={() => go(`/s/${stay.id}`)}>
              <div className="card-title">{title ?? '🔒 この端末では復号できません'}</div>
              <div className="small">
                {formatYmd(stay.checkIn)} → {formatYmd(stay.checkOut)}（{nights(stay.checkIn, stay.checkOut)}泊）
              </div>
              <div className="small muted">{remainingText(stay.expiresAt)}</div>
            </li>
          ))}
        </ul>
      )}

      <footer className="footer">
        <button className="btn btn-danger-outline" onClick={deleteAll}>
          すべてのデータを今すぐ削除
        </button>
      </footer>
    </>
  );
}

function NewStay({ onCancel, onCreated }: { onCancel: () => void; onCreated: (id: string) => void }) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Tokyo';
  const [timeZone, setTimeZone] = useState(tz);
  const today = todayIn(timeZone);
  const [title, setTitle] = useState('');
  const [checkIn, setCheckIn] = useState(today);
  const [checkOut, setCheckOut] = useState(addDays(today, 1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  if (!zones.includes(timeZone)) zones.unshift(timeZone);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await requestPersistence();
      const key = await newKey();
      const sealedTitle = await sealJson(key, 'title', title.trim().slice(0, 60) || 'ホテル');
      const { stay } = await api.createStay({ checkIn, checkOut, timeZone, title: sealedTitle });
      try {
        await saveKey(stay.id, key, stay.expiresAt);
      } catch (err) {
        await api.deleteStay(stay.id).catch(() => undefined);
        throw err;
      }
      onCreated(stay.id);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="panel stack" onSubmit={submit}>
      <label>
        宿泊先（この端末で暗号化されます）
        <input value={title} maxLength={60} placeholder="例：〇〇ホテル 1203号室" onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="row">
        <label>
          チェックイン
          <input type="date" required value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />
        </label>
        <label>
          チェックアウト
          <input type="date" required value={checkOut} min={checkIn} onChange={(e) => setCheckOut(e.target.value)} />
        </label>
      </div>
      <label>
        宿泊地のタイムゾーン
        <select value={timeZone} onChange={(e) => setTimeZone(e.target.value)}>
          {zones.map((z) => (
            <option key={z}>{z}</option>
          ))}
        </select>
      </label>
      <p className="small muted">
        チェックアウト日の終わり（宿泊地時間）に閲覧できなくなり、写真・チェックリストは順次削除されます。
      </p>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          キャンセル
        </button>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? '作成中…' : '作成'}
        </button>
      </div>
    </form>
  );
}

export async function deleteStayEverywhere(stayId: string, onKeyDeleted: () => void): Promise<void> {
  // Shred the key first: even if the server call fails, the remaining ciphertext is unreadable and TTL removes it.
  await deleteKey(stayId);
  onKeyDeleted();
  await api.deleteStay(stayId);
}
