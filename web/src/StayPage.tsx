import { useEffect, useRef, useState } from 'react';
import { deleteStayEverywhere } from './App';
import { api, errorText, type Bucket, type Candidate, type Me } from './api';
import { seal, sealJson, toB64 } from './crypto';
import { go, useStay, type Item, type StayData } from './hooks';
import { jpegUrl, preparePhoto } from './image';
import { cleanLabel, formatYmd, isValuable, nights, remainingText, type Label } from './logic';

export function StayPage({ stayId, me }: { stayId: string; me: Me }) {
  const { data, setData, error, reload, fullPhoto, lock } = useStay(stayId);
  const [viewer, setViewer] = useState<string | null>(null);
  const [capture, setCapture] = useState<File | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    setCapture(e.target.files?.[0] ?? null);
    e.target.value = '';
  };

  if (error) {
    return (
      <>
        <BackBar />
        <p className="error">{errorText(error)}</p>
      </>
    );
  }
  if (!data) return <div className="center muted">読み込み中…</div>;
  const { stay, key, title, photos, items } = data;

  const removeStay = async () => {
    if (!confirm('この滞在の写真とチェックリストをすべて削除します。元に戻せません。')) return;
    try {
      await deleteStayEverywhere(stayId, lock);
      go('/');
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const removeItem = async (it: Item) => {
    try {
      await api.deleteItem(stayId, it.id);
      setData({ ...data, items: items.filter((x) => x.id !== it.id) });
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const removePhoto = async (photoId: string) => {
    const n = items.filter((i) => i.photoId === photoId).length;
    if (!confirm(n ? `この写真と、写真に紐づく${n}件の項目を削除します。` : 'この写真を削除します。')) return;
    try {
      for (const it of items.filter((i) => i.photoId === photoId)) await api.deleteItem(stayId, it.id);
      await api.deletePhoto(stayId, photoId);
      await reload();
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const openViewer = async (photoId: string) => {
    try {
      setViewer(await fullPhoto(photoId));
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  const groups = [...photos.map((p) => ({ photo: p, items: items.filter((i) => i.photoId === p.id) }))];
  const loose = items.filter((i) => !i.photoId || !photos.some((p) => p.id === i.photoId));

  return (
    <>
      <BackBar />
      <h1 className="title">{title}</h1>
      <p className="small">
        {formatYmd(stay.checkIn)} → {formatYmd(stay.checkOut)}（{nights(stay.checkIn, stay.checkOut)}泊・{stay.timeZone}）
      </p>
      <p className="small muted">{remainingText(stay.expiresAt)}</p>
      {msg && <p className="error">{msg}</p>}

      {!key ? (
        <div className="panel">
          <p>
            🔒 この滞在の暗号鍵がこの端末にありません。作成した端末・ブラウザ（Safari とホーム画面アプリは別扱いです）で開いてください。
            鍵がない状態では、誰もこのデータを読むことはできません。
          </p>
        </div>
      ) : capture ? (
        <CaptureFlow
          file={capture}
          data={data}
          me={me}
          onDone={async () => {
            setCapture(null);
            await reload();
          }}
        />
      ) : (
        <>
          <button className="btn btn-primary btn-big" disabled={items.length === 0} onClick={() => go(`/s/${stayId}/check`)}>
            ✅ 出発前チェックを始める（{items.filter((i) => i.checked).length}/{items.length}）
          </button>
          <div className="row">
            <label className="btn">
              📷 写真を撮る
              <input type="file" accept="image/*" capture="environment" hidden onChange={pick} />
            </label>
            <label className="btn">
              🖼 写真を選ぶ
              <input type="file" accept="image/*" hidden onChange={pick} />
            </label>
          </div>
          <ManualAdd data={data} photoIds={photos.map((p) => p.id)} onAdded={reload} />

          <h2>チェックリスト（{items.length}件）</h2>
          {items.length === 0 && photos.length === 0 && (
            <p className="muted">部屋に荷物を広げたら、机・洗面台・ベッド周り・クローゼットなどを撮影してください。</p>
          )}
          {groups.map(({ photo, items: its }) => (
            <section key={photo.id} className="group">
              <div className="group-head">
                <img src={photo.thumbUrl} alt="撮影した写真" className="thumb" onClick={() => openViewer(photo.id)} />
                <button className="link danger small" onClick={() => removePhoto(photo.id)}>
                  写真を削除
                </button>
              </div>
              <ItemList items={its} onDelete={removeItem} />
            </section>
          ))}
          {loose.length > 0 && (
            <section className="group">
              <div className="group-head muted small">写真なし</div>
              <ItemList items={loose} onDelete={removeItem} />
            </section>
          )}
        </>
      )}

      <footer className="footer">
        <button className="btn btn-danger-outline" onClick={removeStay}>
          この滞在のデータを今すぐ削除
        </button>
      </footer>
      {key && viewer && <Viewer url={viewer} onClose={() => setViewer(null)} />}
    </>
  );
}

function BackBar() {
  return (
    <header className="bar">
      <a href="#/">‹ 滞在一覧</a>
    </header>
  );
}

export function Viewer({ url, onClose }: { url: string; onClose: () => void }) {
  return (
    <div className="viewer" onClick={onClose}>
      <img src={url} alt="撮影した写真" />
    </div>
  );
}

function ItemList({ items, onDelete }: { items: Item[]; onDelete: (i: Item) => void }) {
  if (items.length === 0) return <p className="small muted">項目はありません</p>;
  return (
    <ul className="items">
      {items.map((it) => (
        <li key={it.id}>
          <span className={it.checked ? 'done' : ''}>
            {isValuable(it.valuableProb) && <span title="貴重品の可能性">💎 </span>}
            {it.text.name}
            {it.text.where && <span className="muted small">（{it.text.where}）</span>}
          </span>
          <button className="link danger" aria-label="削除" onClick={() => onDelete(it)}>
            ✕
          </button>
        </li>
      ))}
    </ul>
  );
}

function ManualAdd({ data, photoIds, onAdded }: { data: StayData; photoIds: string[]; onAdded: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [where, setWhere] = useState('');
  const [photoId, setPhotoId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = cleanLabel({ name, where });
    if (!label || !data.key) return;
    setBusy(true);
    try {
      await api.addItems(data.stay.id, [
        { label: await sealJson(data.key, 'label', label), photoId: photoId || null, source: 'manual' },
      ]);
      setName('');
      setWhere('');
      setError(null);
      await onAdded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="panel row wrap" onSubmit={submit}>
      <input placeholder="手動で追加（例：充電器）" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <input placeholder="場所（任意）" value={where} maxLength={60} onChange={(e) => setWhere(e.target.value)} />
      <select aria-label="対応する写真" value={photoId} onChange={(e) => setPhotoId(e.target.value)}>
        <option value="">写真なし</option>
        {photoIds.map((id, i) => <option key={id} value={id}>写真 {i + 1}</option>)}
      </select>
      <button className="btn" disabled={busy || !name.trim()}>
        追加
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

// ---- Capture → (optional) AI analysis → review → save --------------------------------------

const CONSENT_KEY = 'lic.aiConsent.v1';

interface Draft extends Candidate {
  selected: boolean;
}

const GROUPS: { bucket: Bucket; title: string; hint: string }[] = [
  { bucket: 'suggested', title: '持ち物の候補', hint: 'あなたの持ち物と判定されたもの' },
  { bucket: 'review', title: '要確認', hint: '持ち物か備品か判断が分かれたもの' },
  { bucket: 'fixture', title: 'ホテル備品と判定', hint: '通常はチェック不要（持ち物なら選択してください）' },
];

function CaptureFlow({ file, data, me, onDone }: { file: File; data: StayData; me: Me; onDone: () => Promise<void> }) {
  const key = data.key!;
  const [step, setStep] = useState<'start' | 'choose' | 'consent' | 'analyzing' | 'review' | 'saving'>('start');
  const [photo, setPhoto] = useState<{ id: string; url: string; b64: string } | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [decision, setDecision] = useState(true);
  const [local, setLocal] = useState(false);
  const [remember, setRemember] = useState(false);
  const [showFixtures, setShowFixtures] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const started = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (photo) return () => URL.revokeObjectURL(photo.url);
  }, [photo]);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setStep('analyzing');
    void (async () => {
      try {
        const p = await preparePhoto(file);
        const [blob, thumb] = await Promise.all([seal(key, 'photo', p.jpeg), seal(key, 'thumb', p.thumb)]);
        if (!mounted.current) return;
        const { photo: saved } = await api.addPhoto(data.stay.id, { blob, thumb });
        if (!mounted.current) return;
        setPhoto({ id: saved.id, url: jpegUrl(p.jpeg), b64: toB64(p.jpeg) });
      } catch (e) {
        setError(errorText(e));
      }
      setStep('choose');
    })();
  }, [file, key, data.stay.id]);

  const finish = async () => {
    await onDone();
  };

  const analyze = async (onDevice: boolean) => {
    if (!photo) return;
    if (!onDevice && !me.cloudPhotoAnalysis) return;
    if (!onDevice && remember) localStorage.setItem(CONSENT_KEY, '1');
    setLocal(onDevice);
    setStep('analyzing');
    setError(null);
    try {
      const result = onDevice
        ? { items: await (await import('./localDetector')).detectLocally(photo.url), decision: false }
        : await api.analyze(photo.b64);
      setDecision(result.decision);
      setDrafts(result.items.map((c) => ({ ...c, selected: c.bucket !== 'fixture' })));
      setStep('review');
    } catch (e) {
      setError(onDevice ? `端末内の画像解析に失敗しました。手動で追加できます。（${errorText(e)}）` : errorText(e));
      setStep('choose');
    }
  };

  const save = async () => {
    const chosen = drafts.filter((d) => d.selected);
    setStep('saving');
    try {
      const payload = [];
      for (const d of chosen) {
        const label = cleanLabel({ name: d.name, where: d.where });
        if (!label) continue;
        payload.push({
          label: await sealJson(key, 'label', label satisfies Label),
          photoId: photo?.id ?? null,
          source: 'ai' as const,
          belongingProb: d.belongingProb,
          valuableProb: d.valuableProb,
        });
      }
      for (let i = 0; i < payload.length; i += 30) await api.addItems(data.stay.id, payload.slice(i, i + 30));
      await finish();
    } catch (e) {
      setError(errorText(e));
      setStep('review');
    }
  };

  return (
    <div className="panel stack">
      {photo && <img src={photo.url} alt="撮影した写真" className="preview" />}
      {error && <p className="error">{error}</p>}

      {step === 'analyzing' && <p className="muted" role="status">{photo ? (local ? '端末内のAIで解析中…（初回はモデルを読み込みます）' : 'クラウドAIが写真を解析中…') : '写真を暗号化して保存しています…'}</p>}

      {step === 'choose' && (
        <>
          {photo && <p className="small">写真を暗号化して保存しました。チェックリストの作り方を選んでください。</p>}
          <button className="btn btn-primary" disabled={!photo} onClick={() => analyze(true)}>端末内AIで候補を作る</button>
          {me.cloudPhotoAnalysis ? <button
            className="btn btn-primary"
            disabled={!photo}
            onClick={() => (localStorage.getItem(CONSENT_KEY) ? analyze(false) : setStep('consent'))}
          >
            クラウドAIで候補を作る（1日{me.analyzeDailyLimit}回まで）
          </button> : <p className="small">写真の平文をサーバーに送らないため、クラウドAI解析は無効です。</p>}
          <button className="btn" onClick={finish}>
            ✍️ 手動で追加する（AIに送信しない）
          </button>
        </>
      )}

      {step === 'consent' && (
        <>
          <h3>AI解析について</h3>
          <ul className="bullets small">
            <li>AI解析を使う場合に限り、この写真は暗号化されていない状態で Azure（Microsoft Foundry）に一時的に送信されます。</li>
            <li>本アプリは送信した写真や解析結果をサーバーに保存・ログ記録しません。保存されるのは、あなたが選んだ項目名（暗号化済み）だけです。</li>
            <li>
              ただし Azure の不正利用監視のため、Microsoft が入力内容を一定期間（最大30日）保持し、不正利用が疑われる場合に限り担当者が確認することがあります。
            </li>
            <li>他人の顔や書類などが写っている写真は送信しないでください。不安な場合は「手動で追加」を使ってください。</li>
          </ul>
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> 次回からこの説明を表示しない
          </label>
          <button className="btn btn-primary" onClick={() => analyze(false)}>
            同意してAIで解析する
          </button>
          <button className="btn" onClick={() => setStep('choose')}>
            戻る
          </button>
        </>
      )}

      {(step === 'review' || step === 'saving') && (
        <>
          {local && <p className="small muted">候補は端末内で検出しました。ホテル備品との区別や、対応外の品物は手動で確認してください。</p>}
          {!local && !decision && <p className="small muted">※ 持ち物/備品の判定モデルが利用できなかったため、すべて候補として表示しています。</p>}
          {drafts.length === 0 && <p className="muted">候補は見つかりませんでした。手動で追加できます。</p>}
          {GROUPS.map(({ bucket, title, hint }) => {
            const list = drafts.map((d, i) => ({ d, i })).filter(({ d }) => d.bucket === bucket);
            if (list.length === 0) return null;
            const collapsed = bucket === 'fixture' && !showFixtures;
            return (
              <section key={bucket} className={`bucket bucket-${bucket}`}>
                <h3 onClick={() => bucket === 'fixture' && setShowFixtures(!showFixtures)}>
                  {title}（{list.length}）{bucket === 'fixture' && (showFixtures ? ' ▲' : ' ▼')}
                </h3>
                <p className="small muted">{local ? '写真から検出した品物。自分の持ち物だけを選択してください。' : hint}</p>
                {!collapsed &&
                  list.map(({ d, i }) => (
                    <div key={i} className="cand">
                      <input
                        type="checkbox"
                        checked={d.selected}
                        aria-label={`${d.name}をチェックリストに入れる`}
                        onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, selected: e.target.checked } : x)))}
                      />
                      <div className="cand-body">
                        <input
                          value={d.name}
                          maxLength={60}
                          onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                        />
                        <div className="small muted">
                          {isValuable(d.valuableProb) && '💎 貴重品の可能性 ・ '}
                          {d.where}
                          {d.belongingProb !== null && ` ・ 持ち物らしさ ${Math.round(d.belongingProb * 100)}%`}
                        </div>
                      </div>
                    </div>
                  ))}
              </section>
            );
          })}
          <button className="btn btn-primary" disabled={step === 'saving'} onClick={save}>
            {step === 'saving' ? '暗号化して保存中…' : `選んだ${drafts.filter((d) => d.selected).length}件をチェックリストに追加`}
          </button>
          <button className="btn" disabled={step === 'saving'} onClick={finish}>
            追加せずに閉じる
          </button>
        </>
      )}
    </div>
  );
}
