import { useEffect, useMemo, useState } from 'react';
import { deleteStayEverywhere } from './App';
import { api, errorText } from './api';
import { go, useStay, type Item } from './hooks';
import { checkOrder, isValuable } from './logic';
import { Viewer } from './StayPage';

/** Departure check: every item is shown with the original photo; the user ticks each one personally. */
export function CheckPage({ stayId }: { stayId: string }) {
  const { data, setData, error, fullPhoto, lock } = useStay(stayId);
  const [msg, setMsg] = useState<string | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);
  // Keep the order stable while the user is ticking items.
  const [order, setOrder] = useState<string[] | null>(null);

  useEffect(() => {
    if (data && !order) setOrder(checkOrder(data.items).map((i) => i.id));
  }, [data, order]);

  const items = useMemo(() => {
    if (!data || !order) return [];
    const byId = new Map(data.items.map((i) => [i.id, i]));
    return order.map((id) => byId.get(id)).filter((i): i is Item => !!i);
  }, [data, order]);

  if (error) return <p className="error">{errorText(error)}</p>;
  if (!data) return <div className="center muted">読み込み中…</div>;
  if (!data.key) {
    return (
      <>
        <a href={`#/s/${stayId}`}>‹ 滞在の詳細に戻る</a>
        <p>この端末に暗号鍵がないため、写真とチェックリストは表示できません。</p>
        {msg && <p className="error">{msg}</p>}
      </>
    );
  }

  const done = items.filter((i) => i.checked).length;
  const allDone = items.length > 0 && done === items.length;

  const toggle = async (it: Item) => {
    const checked = !it.checked;
    const apply = (c: boolean, at: number | null) =>
      setData((d) => d && { ...d, items: d.items.map((x) => (x.id === it.id ? { ...x, checked: c, checkedAt: at } : x)) });
    apply(checked, checked ? Date.now() : null);
    try {
      const r = await api.updateItem(stayId, it.id, { checked });
      apply(checked, r.checkedAt);
      setMsg(null);
    } catch (e) {
      apply(it.checked, it.checkedAt);
      setMsg(errorText(e));
    }
  };

  const resetAll = async () => {
    if (!confirm('すべてのチェックを外しますか？')) return;
    for (const it of items.filter((i) => i.checked)) await toggle(it);
  };

  const finishAndDelete = async () => {
    if (!confirm('この滞在の写真とチェックリストを今すぐ削除します。元に戻せません。')) return;
    try {
      await deleteStayEverywhere(stayId, lock);
      go('/');
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  return (
    <>
      <header className="bar sticky">
        <a href={`#/s/${stayId}`}>‹ 戻る</a>
        <strong>出発前チェック</strong>
        <span className={allDone ? 'ok' : ''}>
          {done}/{items.length}
        </span>
      </header>
      <progress className="progress" value={done} max={Math.max(1, items.length)} aria-label="確認済み項目" />
      <p className="small muted">撮影したときの写真と見比べて、手元にあることを確認したらタップしてください。</p>
      {msg && <p className="error">{msg}</p>}

      <ul className="check-list">
        {items.map((it) => (
          <CheckCard key={it.id} item={it} fullPhoto={fullPhoto} onToggle={() => toggle(it)} onZoom={setViewer} />
        ))}
      </ul>

      {allDone ? (
        <div className="panel done-panel stack">
          <p className="big">登録した項目をすべて確認しました。写真に写っていない場所も最後に見回してください。</p>
          <button className="btn btn-danger" onClick={finishAndDelete}>
            この滞在のデータを今すぐ削除して終了
          </button>
          <p className="small muted">削除しなくても、チェックアウト日の終わりに自動削除されます。</p>
        </div>
      ) : (
        done > 0 && (
          <button className="btn small" onClick={resetAll}>
            チェックをすべて外す
          </button>
        )
      )}
      {viewer && <Viewer url={viewer} onClose={() => setViewer(null)} />}
    </>
  );
}

function CheckCard({
  item,
  fullPhoto,
  onToggle,
  onZoom,
}: {
  item: Item;
  fullPhoto: (id: string) => Promise<string>;
  onToggle: () => Promise<void>;
  onZoom: (url: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let alive = true;
    if (item.photoId)
      fullPhoto(item.photoId)
        .then((u) => alive && setUrl(u))
        .catch((e) => alive && setPhotoError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [item.photoId, fullPhoto]);

  return (
    <li className={`check-card ${item.checked ? 'checked' : ''}`}>
      {item.photoId &&
        (url ? (
          <img src={url} alt={`${item.text.name}を撮影した写真`} onClick={() => onZoom(url)} />
        ) : (
          <div className="img-placeholder">{photoError ?? '写真を復号中…'}</div>
        ))}
      <button className="check-btn" aria-pressed={item.checked} disabled={pending} onClick={async () => {
        setPending(true);
        try { await onToggle(); } finally { setPending(false); }
      }}>
        <span className="box">{item.checked ? '✓' : ''}</span>
        <span className="label">
          {isValuable(item.valuableProb) && '💎 '}
          {item.text.name}
          {item.text.where && <span className="small muted">　{item.text.where}</span>}
        </span>
      </button>
    </li>
  );
}
