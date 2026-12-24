import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FarmMap, type MapShape } from '../components/FarmMap';
import { SpeciesSelect } from '../components/SpeciesSelect';
import { Actions, ErrorText, Field, useAction } from '../components/ui';
import { CopyError, diagnosedCount, looksLikeCopy, readCopy, type CopyFarm } from '../lib/diagnosis/copy';
import { conditionLabel } from '../lib/diagnosis/diagnosis';
import { copyPlan, draftsFromCopy, importFromCopy } from '../lib/diagnosis/openFarm';
import { buildNewFarm, draftCentroid, draftsFromImport, draftTotals, type PaddockDraft } from '../lib/farm/newFarm';
import { PICK_STYLES } from '../lib/farm/paddockStyle';
import { nf, plural } from '../lib/format';
import { distanceKm } from '../lib/geo';
import { coveredAreaHa, type ExtraReason } from '../lib/kml/extras';
import { KmlError, type KmlImport } from '../lib/kml/parseKml';
import { readKml } from '../lib/kml/readKml';
import { formatBr, todayLocal } from '../lib/lots/dates';
import { readBytes } from '../lib/readBytes';
import { useApp, useAppStore } from '../state/AppContext';
import { bringCopy, type CopyLeft } from '../state/bringCopy';

const EXTRA_TEXT: Record<ExtraReason, string> = {
  contorno: 'Contorno: há piquetes desenhados dentro dele',
  repetido: 'Repetido: já há um polígono igual no mesmo lugar',
};

/** Duas fazendas com o centro mais perto que isto são, quase sempre, a mesma aberta de novo. */
const SAME_PLACE_KM = 0.3;

/** Abertura de fazenda pelo mapa (KML ou KMZ) ou pela cópia do diagnóstico. Tela de escritório: é carregada sob demanda. */
export default function NovaFazenda() {
  const store = useAppStore();
  const createFarm = useApp((s) => s.createFarm);
  const farms = useApp((s) => s.farms);
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const findMunicipality = useApp((s) => s.findMunicipality);
  // O município sai da posição; `undefined` enquanto se procura.
  const [municipality, setMunicipality] = useState<string | null | undefined>(null);
  const [imp, setImp] = useState<KmlImport | null>(null);
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [drafts, setDrafts] = useState<PaddockDraft[]>([]);
  // Cópia do aplicativo de diagnóstico: pode trazer várias fazendas; abre-se uma por vez.
  const [copy, setCopy] = useState<CopyFarm[]>([]);
  const [fromCopy, setFromCopy] = useState<CopyFarm | null>(null);
  /** Nome posto pela cópia, para poder trocar junto com a fazenda sem apagar o que foi digitado. */
  const autoName = useRef('');
  /** O que faltou gravar depois de a fazenda já existir. */
  const [left, setLeft] = useState<CopyLeft | null>(null);
  const { busy, error, setError, run } = useAction();

  const pick = (farm: CopyFarm) => {
    setFromCopy(farm);
    setImp(importFromCopy(farm));
    setDrafts(draftsFromCopy(farm));
    const suggested = autoName.current;
    setName((n) => (!n.trim() || n === suggested ? farm.name : n));
    autoName.current = farm.name;
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setReading(true);
    setFileError(null);
    setError(null);
    try {
      const bytes = await readBytes(file);
      if (looksLikeCopy(bytes)) {
        const list = readCopy(bytes);
        setCopy(list);
        pick(list[0]);
      } else {
        const result = await readKml(bytes);
        setCopy([]);
        setFromCopy(null);
        setImp(result);
        setDrafts(draftsFromImport(result));
      }
      setFileName(file.name);
    } catch (err) {
      setImp(null);
      setDrafts([]);
      setCopy([]);
      setFromCopy(null);
      setFileName('');
      setFileError(err instanceof KmlError || err instanceof CopyError ? err.message : 'Não deu para ler o arquivo.');
    } finally {
      setReading(false);
    }
  };

  const patch = (i: number, p: Partial<PaddockDraft>) => setDrafts((list) => list.map((d, k) => (k === i ? { ...d, ...p } : d)));
  const totals = draftTotals(drafts);
  const centroid = useMemo(() => draftCentroid(drafts), [drafts]);
  const out = drafts.map((d, i) => ({ d, i })).filter((x) => !x.d.include);
  // Sobreposição que sobrou depois de tirar contorno e repetido: a soma passa da área coberta.
  const included = drafts.filter((d) => d.include);
  const includedKey = drafts.map((d) => (d.include ? '1' : '0')).join('');
  const covered = useMemo(() => coveredAreaHa(included.map((d) => d.source)), [imp, includedKey]);
  const overlapHa = totals.totalHa - covered;

  // Uma consulta por arquivo lido, e outra se mudar o que entra como piquete de forma a mover o ponto mais de ~1 km.
  const placeKey = centroid ? `${centroid.lat.toFixed(2)},${centroid.lon.toFixed(2)}` : '';
  useEffect(() => {
    if (!centroid) {
      setMunicipality(null);
      return;
    }
    let current = true;
    setMunicipality(undefined);
    void findMunicipality(centroid).then((m) => {
      if (current) setMunicipality(m);
    });
    return () => {
      current = false;
    };
  }, [placeKey, findMunicipality]);
  const shapes: MapShape[] = useMemo(
    () => (imp ? imp.paddocks.map((p, i) => ({ id: String(i), name: p.name, rings: [p.outer, ...p.holes] })).filter((_, i) => includedKey[i] === '1') : []),
    [imp, includedKey],
  );
  const points = useMemo(() => (imp ? imp.waterPoints.map((w) => ({ lat: w.position[1], lon: w.position[0] })) : []), [imp]);

  const submit = () => {
    const built = buildNewFarm({ name, municipality: municipality ?? '', drafts, waterPoints: imp?.waterPoints ?? [] });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    let missing: CopyLeft | null = null;
    void run(
      async () => {
        const r = await createFarm(built.value);
        if (!r.ok || !fromCopy) return r;
        // Daqui em diante a fazenda existe: o que falhar não pode levar a abrir outra.
        missing = await bringCopy(store, copyPlan(fromCopy, drafts, built.value, todayLocal()));
        setLeft(missing);
        return r;
      },
      () => {
        if (!missing) navigate('/mapa');
      },
    );
  };

  // Enquanto grava, a própria fazenda nova já está na lista.
  const near = centroid && !busy ? farms.find((f) => f.centroid && distanceKm(f.centroid, centroid) < SAME_PLACE_KM) : undefined;

  if (left) {
    const parts = [left.modules.length ? plural(left.modules.length, 'módulo', 'módulos') : '', left.diagnoses.length ? plural(left.diagnoses.length, 'diagnóstico', 'diagnósticos') : ''].filter(Boolean).join(' e ');
    return (
      <section className="card flex flex-col gap-3.5" aria-label="Faltou uma parte">
        <h1 className="big m-0 text-[26px]">Fazenda aberta, faltou uma parte</h1>
        <p className="m-0 max-w-[62ch]">
          <b>{name}</b> já está no app, com os piquetes. {left.modules.length + left.diagnoses.length === 1 ? 'Não entrou' : 'Não entraram'}: <b>{parts}</b>.
        </p>
        <ErrorText>{left.error}</ErrorText>
        {left.diagnoses.length ? <p className="k m-0 max-w-[62ch]">Se for deixar para depois, guarde o arquivo: os diagnósticos também entram por Análise → Diagnóstico → Importar.</p> : null}
        <Actions>
          <button
            type="button"
            className="btn btn-pri"
            disabled={busy}
            onClick={() => {
              let still: CopyLeft | null = null;
              void run(
                async () => {
                  still = await bringCopy(store, left);
                  setLeft((cur) => still ?? cur);
                  return { ok: true as const, value: undefined };
                },
                () => {
                  if (!still) navigate('/mapa');
                },
              );
            }}
          >
            {busy ? 'Gravando…' : 'Tentar de novo'}
          </button>
          <Link to="/mapa" className="btn">
            Ir para o mapa
          </Link>
        </Actions>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-4 desk:gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="big m-0 text-[30px] desk:text-[34px]">Abrir fazenda</h1>
        <p className="k m-0">A fazenda nasce do mapa: cada polígono do arquivo vira um piquete.</p>
      </div>

      <section className="card flex flex-col gap-3.5" aria-label="Dados da fazenda">
        <h2 className="h2">1. Dados</h2>
        <Field label="Nome da fazenda" hint="O município é preenchido sozinho, pela posição do mapa.">
          {(id) => <input id={id} className="in" value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
      </section>

      <section className="card flex flex-col gap-3.5" aria-label="Mapa">
        <h2 className="h2">2. Mapa</h2>
        <Field label="Arquivo do mapa" hint="KML ou KMZ do Google Earth, com os piquetes desenhados como polígono. Ou a cópia (.json) do PV Diagnóstico, que já traz nomes, capim, módulos e o estado dos pastos.">
          {(id) => (
            <input
              id={id}
              className="in py-2.5 file:mr-3 file:rounded-full file:border-0 file:bg-brand file:px-3.5 file:py-1.5 file:text-sm file:font-semibold file:text-onbrand"
              type="file"
              accept=".kml,.kmz,.json,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz,application/json"
              onChange={(e) => void onFile(e)}
            />
          )}
        </Field>
        {reading ? (
          <p className="k m-0" role="status">
            Lendo o arquivo…
          </p>
        ) : null}
        <ErrorText>{fileError}</ErrorText>

        {copy.length > 1 && fromCopy ? (
          <Field label="Fazenda da cópia" hint={`A cópia tem ${copy.length} fazendas. Abra uma por vez.`}>
            {(id) => (
              <select id={id} className="in" value={copy.indexOf(fromCopy)} onChange={(e) => pick(copy[Number(e.target.value)])}>
                {copy.map((f, i) => (
                  <option key={f.ref} value={i}>
                    {f.name || 'Sem nome'} ({plural(f.pastures.length, 'área', 'áreas')})
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}

        {imp ? (
          <>
            <p className="m-0 text-sm" role="status">
              <b>{fileName}</b>: {totals.count} {totals.count === 1 ? 'piquete' : 'piquetes'}, {nf(totals.totalHa, 2)} ha no total
              {imp.waterPoints.length ? `, ${imp.waterPoints.length} ${imp.waterPoints.length === 1 ? 'bebedouro' : 'bebedouros'}` : ''}.
            </p>
            {fromCopy ? (
              <p className="note">
                Da cópia do diagnóstico vêm também {plural(fromCopy.modules.filter((m) => fromCopy.pastures.some((p) => p.moduleRef === m.ref)).length, 'módulo', 'módulos')} e {plural(diagnosedCount(fromCopy), 'diagnóstico', 'diagnósticos')}.
                {fromCopy.skipped.diagnoses ? ` ${plural(fromCopy.skipped.diagnoses, 'diagnóstico está', 'diagnósticos estão')} com data impossível e não entra${fromCopy.skipped.diagnoses === 1 ? '' : 'm'}.` : ''}
              </p>
            ) : null}
            {near ? (
              <p className="note border-warn text-warn">
                Você já tem uma fazenda neste lugar: <b>{near.name}</b>. Abrir de novo cria uma segunda, sem o histórico.
                {fromCopy ? ' Para levar só os diagnósticos, abra essa fazenda e use Análise → Diagnóstico → Importar.' : ''}
              </p>
            ) : null}
            {out.length ? (
              <p className="note">
                {out.length === 1 ? 'Um polígono ficou de fora' : `${out.length} polígonos ficaram de fora`} da área (contorno ou desenho repetido). Confira a lista abaixo dos piquetes.
              </p>
            ) : null}
            {overlapHa > Math.max(1, 0.03 * totals.totalHa) ? (
              <p className="note border-warn text-warn">
                Ainda há polígonos um por cima do outro: a soma dá {nf(totals.totalHa, 1)} ha e a área coberta no mapa é de cerca de {nf(covered, 1)} ha. Tire os que sobram.
              </p>
            ) : null}
            {imp.ignored.lines ? (
              <p className="note">
                {imp.ignored.lines === 1 ? 'Um caminho foi ignorado' : `${imp.ignored.lines} caminhos foram ignorados`}. No Google Earth, piquete precisa ser desenhado como polígono, não como caminho.
              </p>
            ) : null}
            {imp.ignored.invalidPolygons ? (
              <p className="note">
                {imp.ignored.invalidPolygons === 1 ? 'Um polígono sem área foi ignorado' : `${imp.ignored.invalidPolygons} polígonos sem área foram ignorados`}.
              </p>
            ) : null}
            <div className="rounded-[14px] border border-line bg-bg p-2">
              <FarmMap
                label="Prévia do mapa"
                shapes={shapes}
                points={points}
                styleOf={(id) =>
                  drafts[Number(id)]?.grazing
                    ? PICK_STYLES.other
                    : PICK_STYLES.here
                }
              />
            </div>
          </>
        ) : null}
      </section>

      {imp ? (
        <section className="card flex flex-col gap-3.5" aria-label="Piquetes">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-col gap-1">
              <h2 className="h2">3. Piquetes</h2>
              <p className="k m-0 max-w-[62ch]">
                Confira as áreas com as que você conhece. Desmarque o que não é pasto (reserva, sede, represa). Dá para corrigir nome e capim depois.
              </p>
            </div>
            <Field label="Capim de todos">
              {(id) => <SpeciesSelect id={id} value={null} empty="Aplicar a todos…" onChange={(species) => (species ? setDrafts((list) => list.map((d) => ({ ...d, species }))) : undefined)} />}
            </Field>
          </div>

          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Piquetes que entram">
            {drafts.map((d, i) => !d.include ? null : (
              <li key={i} className={`flex flex-col gap-2.5 rounded-[14px] border bg-bg p-3 ${d.grazing ? 'border-line2' : 'border-line opacity-80'}`}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="k text-xs">{d.source.folder ?? 'Sem pasta'}</span>
                  <span className="font-display text-[17px] font-bold">{nf(d.source.areaHa, 2)} ha</span>
                </div>
                <div className="grid grid-cols-[1fr_1fr] gap-2.5">
                  <input className="in" aria-label={`Nome do piquete ${i + 1}`} value={d.name} onChange={(e) => patch(i, { name: e.target.value })} />
                  <SpeciesSelect label={`Capim de ${d.name}`} value={d.species} onChange={(species) => patch(i, { species })} />
                </div>
                {fromCopy ? <CopyLine farm={fromCopy} index={i} /> : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm">
                    <input type="checkbox" className="h-5 w-5 accent-brand" checked={d.grazing} onChange={(e) => patch(i, { grazing: e.target.checked })} />
                    Área de pastejo
                  </label>
                  <button type="button" className="btn px-3 text-[13px]" aria-label={`Deixar ${d.name} de fora`} onClick={() => patch(i, { include: false })}>
                    Não é piquete
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {out.length ? (
            <details className="rounded-[14px] border border-line2 p-3" open={out.length <= 5}>
              <summary className="cursor-pointer font-display text-[16px] font-semibold">Ficaram de fora ({out.length})</summary>
              <p className="k m-0 mt-1 text-xs">Não viram piquete nem somam área.</p>
              <ul className="m-0 mt-2 flex list-none flex-col p-0" aria-label="Fora da área">
                {out.map(({ d, i }) => (
                  <li key={i} className="flex items-center justify-between gap-3 border-t border-line py-2 first:border-t-0">
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm">
                        {d.name} · {nf(d.source.areaHa, 2)} ha
                      </span>
                      <span className="k text-xs">{d.extra ? EXTRA_TEXT[d.extra] : 'Tirado por você'}</span>
                    </span>
                    <button type="button" className="btn shrink-0 px-3 text-[13px]" aria-label={`Incluir ${d.name} como piquete`} onClick={() => patch(i, { include: true })}>
                      Incluir
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      ) : null}

      <section className="card flex flex-col gap-3.5" aria-label="Conferir e abrir">
        {imp ? (
          <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-3 desk:grid-cols-4">
            <div>
              <dt className="k text-xs">Área útil (pastejo)</dt>
              <dd className="big m-0 mt-1 text-[24px] text-brand">{nf(totals.grazingHa, 2)} ha</dd>
            </div>
            <div>
              <dt className="k text-xs">Área total</dt>
              <dd className="big m-0 mt-1 text-[24px]">{nf(totals.totalHa, 2)} ha</dd>
            </div>
            <div>
              <dt className="k text-xs">Piquetes de pastejo</dt>
              <dd className="big m-0 mt-1 text-[24px]">
                {totals.grazingCount} de {totals.count}
              </dd>
            </div>
            <div>
              <dt className="k text-xs">Município (pelo centroide)</dt>
              <dd className="m-0 mt-1 text-sm" role="status">
                {municipality === undefined ? 'Procurando…' : municipality ?? 'Não achei agora; o app tenta de novo ao abrir.'}
                <span className="k block text-xs">
                  {centroid ? `${nf(centroid.lat, 4)}; ${nf(centroid.lon, 4)}` : '—'} · © OpenStreetMap
                </span>
              </dd>
            </div>
          </dl>
        ) : null}
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap gap-2.5">
          <button type="button" className="btn btn-pri" disabled={busy || reading} onClick={submit}>
            {busy ? 'Abrindo…' : 'Abrir fazenda'}
          </button>
          <Link to="/fazendas" className="btn">
            Cancelar
          </Link>
        </div>
      </section>
    </div>
  );
}

/** O que veio da cópia para este piquete: módulo e último estado. */
function CopyLine({ farm, index }: { farm: CopyFarm; index: number }) {
  const p = farm.pastures[index];
  const module = farm.modules.find((m) => m.ref === p.moduleRef);
  const parts = [module?.name, p.diagnosis ? `${conditionLabel(p.diagnosis.condition)} em ${formatBr(p.diagnosis.date)}` : null, p.use].filter(Boolean);
  return parts.length ? <span className="k text-xs">{parts.join(' · ')}</span> : null;
}
