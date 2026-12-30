# PVPro3 — guia para Claude Code

Sistema de gestão de pastagem de bovinos de corte por **lotação ocorrida**: o que realmente aconteceu em cada piquete, calculado das movimentações de gado registradas, não de estimativa de oferta. Não depende de medição de altura. **Independente do PV Pro**: repositório, banco Supabase e projeto Vercel próprios, todos chamados `pvpro3`. No ar em `https://pv-pro3.vercel.app`; a Vercel publica a cada envio ao `main`.

Dono: Lucas Teixeira, agrônomo, Pasto Verde Consultoria (Bahia). **O Lucas não programa**: passos manuais (SQL Editor, painel do Supabase, Vercel) vão explicados clique a clique.

Histórico de decisões e entregas com data: `docs/HISTORICO.md`. Consultar para saber **por que** algo é assim; onde discordar deste guia, vale este guia.

## Regras de trabalho

- **Código só muda quando o Lucas escrever literalmente "Atualizar código ok"**, mesmo que ele peça a mudança com outras palavras. Discutir e planejar é livre. Exceção registrada: pedidos amplos explícitos como "Faça todo o código" valeram para a etapa toda daquele pedido.
- Português do Brasil, direto. Crítica honesta: se algo não se sustenta, dizer.
- Investigar e testar antes de implementar. Nunca entregar sem ter rodado. Implementação completa depois do ok, nunca parcial. Não afirmar que fez algo sem ter feito.
- Decisão tomada sem perguntar ao Lucas vai para "Decisões que o Lucas pode rever", abaixo.
- **Celular Android primeiro**: toda tela cabe em ~360 px, alvos de toque de 44 px. Uso em campo, muitas vezes sem sinal.
- **Dashboard bonito e bem montado é inegociável.**
- Nunca "apagar tudo" sem confirmação. Apagar é suave (`deleted_at`) e reversível, em todas as tabelas.
- Repositório público: nenhum nome de fazenda real e nenhum KML real entram nele.

## Comandos

```bash
npm install
npm run dev        # desenvolvimento; ?demo abre a fazenda inventada, em memória
npm test           # Vitest
npm run typecheck  # tsc --noEmit
npm run build      # tipos + dist/ com service worker
npm run preview    # testar instalação e uso offline (service worker só existe no build)
```

Antes de dar por pronto: `npm test` e `npm run build` verdes, e tela conferida em 360 px.

## Definições de lotação (do Lucas, não alterar sem perguntar)

**UA = cabeças × peso médio (kg) ÷ 450.** Lotação sempre em **UA/ha**, nunca em kg de MS na tela.

| Indicador | Definição |
|---|---|
| **Instantânea** | UA presentes agora ÷ área. Mostra dias de uso. Só existe com gado dentro. |
| **Ocorrida** | UA médias **durante o período de pastejo** ÷ área. Fixa depois que o gado sai; não muda com o descanso. |
| **Global do ciclo** | UA-dia do pastejo ÷ área ÷ (dias de pastejo + dias de descanso). É aqui que o descanso entra. |
| **Global da fazenda** | UA totais ÷ área útil. |
| **Anual** | UA-dia no período ÷ área ÷ dias do período. Só na aba Análise, nunca no cartão do piquete. |

- Cartão do piquete (mapa): ocupado ou não e as últimas informações. Em descanso: ocorrida do último pastejo e global do ciclo. Ocupado: instantânea e ocorrida até agora. O acumulado do ano não vai no cartão.
- **Período de pastejo é do piquete, não do lote** (`paddockPeriods` em `src/lib/calc/occupancy.ts`): enquanto houver gado é um período só; lote que sai e outro que entra no mesmo dia continuam o período; dois lotes juntos somam UA; só um dia inteiro vazio encerra.
- Convenção de dias: o dia pertence ao piquete onde o lote termina o dia. Entrou 1/11, saiu 13/11 = 12 dias. Para quem ainda está, hoje conta.
- Pergunta subjetiva na saída (rapado, no ponto, sobrou): fora por agora.

## Modelo de dados: log de eventos, estado derivado

- Cada lote tem um log de eventos com data própria (pode ser retroativa). Tipos: `inicio`, `animais_entrada`, `animais_saida`, `transf_in`, `transf_out`, `pesagem`, `categoria`, `suplemento`, `piquete_entrada`, `piquete_saida`. A estadia não é gravada: é derivada dos eventos de piquete. (No simulador os nomes eram outros: `entrada`/`saida` = animais.)
- **Tudo que a tela mostra é derivado do log.** `lots` guarda só o nome. Nunca confiar em campo-cache (peso, cabeças, piquete atual).
- Toda mutação passa por `mutate`: snapshot, aplica, deriva, valida e desfaz sozinha se der erro. `validate`: cabeças nunca negativas; nada antes da formação do lote. `closeZero`: lote que zera fecha a estadia no dia em que zerou.
- Peso ao entrar animais: `(h·w + n·kg) / (h + n)`. Pesagem sobrescreve o peso do lote naquele dia.
- IDs gerados no aparelho (UUID), para a fila offline não duplicar. Reenviar o mesmo id é seguro em toda gravação de campo.
- Data de registro: do ano 2000 até hoje (o banco aceita até amanhã, por causa do fuso). Peso até 1.500 kg por cabeça. Conferido no app (`dateProblem`) e no banco (`check_record_date`).

### Invariantes (o PV Pro pagou para descobrir)

1. Onde o lote está é **deduzido do histórico**, na leitura e na gravação, nunca de um campo gravado.
2. Mover lote grava saída e entrada **numa transação só, com `seq` crescente** (saída antes). Ordem por `data, seq`, data pura sem horário, `seq` do servidor.
3. Entrada retroativa não passa na frente de uma saída posterior. Reafirmar entrada onde o lote já está grava só a entrada (saída+entrada no mesmo piquete partiria a estadia e contaria o gado duas vezes).
4. Apagar a última pesagem devolve o peso da anterior; sem pesagem, vale o peso do cadastro.
5. **GMD é uma conta só**, num módulo só, lida por todas as telas. Compara os dois últimos **dias** com pesagem (vale a mais recente do dia). Duas pesagens no mesmo dia: GMD nulo, nunca divisão por zero. **GMD é essencial e inegociável.** Desconta a mistura de animais que entram ou saem entre as pesagens (`weighIntervals`, a mesma base da produção em @); sem movimento é a diferença das médias ÷ dias. Usa só pesagens; o peso do cadastro só conta se marcado como peso de balança.
6. O PostgREST corta em **1000 linhas** sem avisar: paginar com ordem estável por `data, id`.
7. Piquete não fica ocupado por lote que não existe mais.
8. Apagar é suave (`deleted_at`).
9. Lote sem movimentação, lote com piquete mas sem entrada e lote cuja última movimentação foi saída são três situações diferentes, e a tela diz qual é.

## Suplementação

- Registro em **% do PV por dia**, com data, no log do lote. Consumo total: **2,5% do PV** (`INTAKE`), igual para todas as categorias.
- Só conta o suplemento acima de **0,3% do PV** (`LIMIAR`), o ano todo. `cutF(sp) = max(0, min(sp, 2,5) − 0,3) / 2,5`; `pastoF = 1 − cutF`; UA de pasto = UA × pastoF. A ocorrida de pasto usa UA de pasto.
- Regra isolada em `src/lib/calc/supplement.ts`. Para a regra original do Lucas ("1% corta 40%"), `thresholdPct: 0`.
- **Na tela nunca mostrar o percentual de capim substituído.** Mostrar kg/cab/dia de suplemento e UA de pasto. Botão **Suplemento** no cartão do lote.

## Clima

- Pelo **centroide** da fazenda, Open-Meteo direto do navegador, coordenada arredondada em 2 casas. Arquivo com **`models=era5`** (sem ele vem o IFS, 45% acima da estação ANA de referência; ERA5 ~14%). Dez anos de ERA5 + 92 dias recentes + 7 de previsão, guardados 6 h no aparelho.
- **Chuva registrada** (pluviômetro ou vaqueiro) tem prioridade sobre a estimada. Gráfico mostra as duas, marcando qual é qual. Várias leituras no mesmo dia somam.
- Total do ano abaixo do quadro de chuva: ano civil e 12 meses, estimada, registrada e normal até a mesma data (`rainTotals`).
- **ETP = ET0 FAO-56 do Open-Meteo** (`et0_fao_evapotranspiration`, na mesma chamada da chuva). Balanço hídrico **diário** com CAD 75 mm, sem restrição até gastar metade da CAD (p = 0,5) e **Kc 1,0 o ano todo** (`KC_PASTURE`). Cópia de clima antiga, sem ET0, serve só para chuva e temperatura.

## Projeção de capacidade de suporte

Equação pedida pelo Lucas (Tonato, Barioni e Pedreira, Embrapa; N de Martha Jr.):

```
P  = M × PPR × FH + N × RN        (kg MS/ha/dia)
PPR = (T − Tb) / (Tótima − Tb), limitado em 1
FH  = ETR/ETP do mês, entre 0 e 1 (linear)
Tótima = 30 °C   Tb = 15,5 °C (decumbens, humidícola) | 16,5 °C (demais)
RN  = 26 kg MS por kg de N
capacidade (UA/ha) = P × eficiência / 11,25     (11,25 = 450 kg × 2,5%)
eficiência de pastejo = 50%
```

- **Duas curvas lado a lado: "Sem adubação" (M 55, cor `#D55181`) e "Adubado" (M 105, cor `#3987E5`).** O M do módulo substitui o padrão só na condição marcada nele. O pasto "como está" (pior mês, alerta do Painel) usa a curva da condição de cada módulo.
- **M 55 sem adubo** (era 40 até 30 dez 2026): conferido num ensaio só, de decumbens sem adubo em Itapetinga, que com o clima do app pede M 51 (43 a 62). O 105 não tem ensaio que o confirme. O M padrão vale para módulo novo e pasto avulso; **módulo já gravado guarda o M dele**.
- **Nomes na tela: "Sem adubação" e "Adubado". Nunca "extensiva"**, em nenhuma tela. No banco e no código seguem `'extensiva'`/`'adubada'`.
- **N registrado não soma em nenhuma curva** (M 105 já é adubado). Entra na conta da dose de N e no M calibrado. N aplicado tem efeito distribuído em 60 dias.
- **M calibrado**: opção à parte, desligada por padrão; só com 6+ meses de lotação registrada; mede o **manejo**, não o pasto, e a tela diz isso. No M de referência não há memória.
- **FH em degrau foi abandonado** ("1 se ETR/ETM ≥ 0,5" deixava quase o ano todo sem efeito da chuva e inflava a capacidade em ~35%). Não voltar.
- Cenários: a partir da água no solo de hoje, cada um dos últimos 10 anos é repetido dia a dia nos 12 meses à frente. Normal = mediana do FH do mês, seco = quantil 20%, chuvoso = 80%; mesma temperatura nos três, então a faixa nunca se inverte. Mês sem dado de clima sai "sem dados" (NaN), nunca FH = 1. Janela de 12 meses (`HORIZON`).
- Águas e seca: os seis meses seguidos de maior chuva normal no centroide (`wetSeason`), nunca pelo calendário.
- **Dose de N**: `need = meta × 11,25 / eficiência`; déficit = need − P; `kg N/ha = déficit × dias / (RN × FH)`. Sem dose quando FH < 0,5 (a tela explica). Aviso de teto quando a meta passa de M 250.
- Alerta no Painel quando a lotação atual passa 5% da capacidade do mês.
- **Não há "seca = 50%" no cálculo** e o número não aparece na tela. A seca sai de PPR e FH.
- **Cabeças por mês** (`headsPlan`): capacidade do pasto como está ÷ UA de pasto por cabeça de hoje. Usa o peso e o suplemento de hoje, e a tela diz isso. Os meses não se somam.
- PDF da projeção gerado no aparelho (jsPDF + autotable sob demanda, no precache): `src/lib/report/projectionPdf.ts`, na identidade da marca; `pdfText` troca −, →, ≥ (fonte WinAnsi).
- **Não validado com fazenda real**: M calibrado, eficiência 50%, CAD 75 mm, consumo 2,5%. Não vender como validado.
- O PV Pro tem outra implementação de Martha Jr. **Não é o mesmo modelo**; aqui vale esta.

## Produção, relatório e planilhas

- **Produção** (`src/lib/calc/production.ts`): só ganho medido entre duas balanças, dividido por igual pelos dias e pelo piquete onde o lote estava. Lote sem duas pesagens fica fora, e a tela diz quais. @ com 50% de rendimento (`CARCASS_YIELD`), confirmado pelo Lucas em 22 dez 2026.
- **Peso na saída** (`weightKg` em `animais_saida`): opcional, some na morte. Não muda o peso médio do lote; entra na venda em @ e no ganho.
- **Relatório do mês** (`monthly.ts` calcula, `monthlyPdf.ts` desenha) e PDF da projeção usam as peças de `src/lib/report/pdfKit.ts` (faixa, logo, rodapé).
- **Planilhas** (`csv.ts`): `;`, vírgula decimal, UTF-8 com marca, texto que começa com `= + - @` leva apóstrofo. O app não lê de volta: não é backup.

## Diagnóstico das pastagens

O diagnóstico é feito no pasto pelo **PV Diagnóstico**, outro aplicativo do Lucas, que não muda por causa deste. Entra aqui pela cópia de segurança dele (`.json`), lida no aparelho (`src/lib/diagnosis/copy.ts`; nada da cópia entra sem conferir tipo e tamanho).

- **Abrir fazenda pela cópia** (`openFarm.ts`, `src/state/bringCopy.ts`): vêm mapa, nomes, capim, módulos, o que não é pasto e os diagnósticos. A fazenda grava primeiro; se o resto falhar, a tela diz o que faltou e tenta de novo.
- **Importar numa fazenda já aberta** (Análise → Diagnóstico): o pasto é achado **pela posição no mapa**, nunca pelo nome ("P01" existe em toda fazenda). Precisa de 70% de sobreposição nos dois sentidos; o que não casa é escolhido à mão.
- Tabela `paddock_diagnoses`: uma linha por piquete e visita, nada é sobrescrito. A mesma cópia não entra duas vezes (piquete + momento da anotação). Duas anotações no mesmo dia: vale a última.
- Estados e invasoras com os mesmos nomes do PV Diagnóstico. Cores em `CONDITION_COLORS`, conferidas para daltonismo.
- Cruzamento com a lotação (`src/lib/diagnosis/analysis.ts`): lotação e descanso por estado, no mesmo período do Histórico, e antes e depois entre as duas últimas visitas. **É comparação, não prova de causa, e a tela diz isso.**

## Arquitetura

- PWA na Vercel, backend Supabase. Vite, React 18, TypeScript, Tailwind, Zustand, React Router 7, Leaflet, Recharts, vite-plugin-pwa. Migrações versionadas em `supabase/migrations/`.
- `overrides` no `package.json` troca o `glob` de dentro do `workbox-build` (aviso do `npm audit`). Tirar quando o `vite-plugin-pwa` vier com versão nova.
- **O app vai ao ar antes de o Lucas rodar o SQL.** Toda tela nova que depende de tabela nova precisa funcionar sem ela (`schemaMissing`, `diagnosesReady`) e avisar na tela.
- **Offline**: ações de campo (mudança de gado, chuva, pesagem, registros do lote) funcionam sem sinal com fila no aparelho, para o consultor e para o caderno. Ações de escritório (análise, projeção, importação) exigem sinal.
- **Ações de campo nunca ficam em chunk carregado sob demanda** (sem sinal a tela gira para sempre). Telas de escritório podem ser lazy, com fallback de 8 s e "tentar de novo". Toda chamada ao Supabase com timeout de 8 s.
- **Abrir sem sinal**: cópia do aparelho vai para a tela antes de qualquer rede; usuário lembrado (`pvpro3:lastUser`) mesmo com sessão vencida; **nada fala com o servidor sem sessão válida** (token vencido responde como anônimo e devolve vazio); sessão renovada ou sinal de volta → `resync`.
- Qualquer serviço externo novo precisa entrar no `connect-src` do `vercel.json`, senão o navegador bloqueia. Hoje: Supabase, Open-Meteo, Nominatim (este com `referrerPolicy: 'origin'`).
- KML/KMZ (JSZip): guarda lat/lon original, desconta buracos, limite 25 MB (60 MB descompactado) e 2.000 polígonos. Contorno/perímetro e desenho repetido ficam de fora (`src/lib/kml/extras.ts`). Município pelo centroide (Nominatim).
- Rebanho de hoje entra por CSV (`src/lib/lots/herdCsv.ts`). Histórico por planilha: descartado por ora.

### Acesso

- **Administrador** (`app_admins`): só ele abre fazenda nova; não enxerga fazenda de que não é dono.
- Convite por e-mail (`farm_invites`); cadastro sem convite é recusado pelo hook `hook_before_user_created` (precisa estar ligado no painel).
- **Vale sempre a última decisão do dono**: dar ou tirar acesso fecha o convite aberto do mesmo e-mail, e convite não devolve acesso a quem já teve e perdeu.
- `viewer` = "leitura + campo" (padrão do convite, para o cliente): vê tudo menos o link do caderno, grava só mudança de piquete, pesagem e chuva, e só desfaz o que ele gravou. Na chuva, soma à leitura do consultor, sem apagar nem substituir. Regra no banco (`is_farm_editor`), não só na tela. `member` = acesso completo.
- Alteração que o banco não permite **não dá erro: muda zero linhas**. Por isso `supabaseRepo` pede as linhas de volta e confere quantas mudaram (`checkChanged`).
- Fazenda que sai da lista do servidor sai também do aparelho (`cache.keepOnlyFarms`); a fila não enviada fica.
- Nenhuma tabela tem acesso de anônimo nem DELETE. Função com privilégio elevado fixa `search_path` e confere vínculo ou token.

### Caderno da equipe (link do vaqueiro)

- Um link por fazenda, na tabela `farm_links`, que só quem tem acesso completo lê. **Ele muda sozinho quando alguém perde o acesso completo**, e o app avisa para mandar o novo à equipe. `farms.share_token` ficou vazia, só para versão antiga do app não quebrar: não usar.
- O link público abre formulário sem login. O relato chega por função que confere o token. Relato fica "novo" até o consultor revisar e **lançar** como evento (badge de pendência).
- **Escopo: só chuva e mudança de gado.** Sem pesagem, sem ocorrência. Pesagem entra pelo consultor ou pelo cliente na tela **Campo** (`/campo`).
- O vaqueiro informa a data (☀️ Hoje / 🌙 Ontem / 📅 Outro); relato sem data cai no dia do envio.
- **Padrão da tela do vaqueiro, manter em qualquer mudança**: figura grande, emoji, pouca leitura, nada de digitar além do nome. Dois botões gigantes (🌧️ CHOVEU, 🐮 MUDEI O GADO), teclado numérico grande, lote numa lista com "está no pasto X · N cabeças", pasto pelo mapinha ou botão, telas ✅ Enviado / 📥 Guardado / ⚠️ Não deu certo.

## Design

**Identidade da Pasto Verde, só modo claro** (Lucas, 21 dez 2026: a paleta escura com verde-limão ficou parecida com a de outro app; o modo escuro ficou para depois, e **sem dourado em área grande**, que ele achou com tom de terra).

- Tokens em `tailwind.config.js`: fundo creme `#F7F6F2`, card branco, `brand` `#2F4538`, `onbrand` `#F7F6F2` (texto sobre o verde), `gold` `#C8A951`, texto `#1F2E25`, secundário `#5C6B61`, alerta `#B04A0E`, sem dado `#7C867E`, rampa `#DFE9DB` `#AECBAC` `#6F9F79`.
- `gold` só em filete, no piquete ocupado e em texto sobre o verde: no creme o contraste é 2,1.
- Cores do mapa e da escolha de piquete em `src/lib/farm/paddockStyle.ts`. Cartão de destaque: classe `hero`.
- Títulos de página em Georgia (`font-title`; no Android, Gelasio, que vai no pacote). Números e corpo em Inter, tabulares.
- Logo em `public/marca/` (branco com transparência, só sobre o verde) e `src/components/Brand.tsx`.

- Mapa: cor do módulo; piquete **ocupado = tom mais escuro da mesma cor + símbolo do boi**; sem módulo em cinza. Seletor "Cor por: Módulo | Descanso | Estado" (`src/lib/farm/paddockStyle.ts`), com faixas de descanso 0–9, 10–19, 20–29 e 30+ dias; "Estado" só aparece com diagnóstico, e escreve o estado dentro do piquete. Letra sobre a cor: `textOn`.
- **Fila de trocas** (`moveQueue`): move todos os lotes do piquete (dá para desmarcar quem fica), pula piquete ocupado, não repete destino e avisa descanso abaixo de 30 dias (`REST_TARGET_DAYS`).
- Gráficos em SVG na largura real (`ResizeObserver`), fonte 12 px.
- Seis áreas: Painel, Mapa, Módulos, Rebanho, Clima, Análise (Histórico | Diagnóstico | Projeção). Capturas do simulador em `reference/telas/`.

## Estado atual (24 dez 2026)

Etapas 1 a 4 do roteiro feitas e testadas, mais o diagnóstico das pastagens. Etapa 5 (teste com um cliente por 60 a 90 dias) não começou.

Conferido de fora em 23 dez 2026: migrações 1 a 5 rodadas, "Confirm email" ligado, senha mínima de 8, volta do "esqueci a senha" cadastrada.

**Falta o Lucas fazer ou confirmar** (atualizar aqui quando ele disser):
- [ ] `supabase/pendentes.sql` rodado: contém só a migração de 23 dez (`acesso_e_diagnostico`). Sem ela o app funciona, sem a aba Diagnóstico e com as regras de acesso antigas. Migração nova depois desta entra no mesmo arquivo, no lugar do que já foi rodado.
- [ ] Site URL = `https://pv-pro3.vercel.app` (Authentication → URL Configuration).
- [ ] Hook "Before User Created" ligado.
- [ ] Plano do Supabase: gratuito ou Pro? (gratuito pausa, não faz backup nem tem a proteção contra senha vazada; o keep-alive em `.github/workflows/` só serve no gratuito e para após 60 dias sem commit).

Ainda não existe: reimportar KML ou redesenhar piquete, excluir fazenda (o banco não libera `deleted_at` em `paddocks` nem em `farms`), corrigir outro campo de um registro além da data, satélite no mapa.

## Pendências e riscos

1. Nada testado com fazenda real. Falta um cliente com 60 a 90 dias de movimentação e o KML dele. Exigir uma pesagem no início e uma no fim do período de teste (o caderno não tem pesagem, então o peso fica parado entre visitas).
2. Consumo de 2,5% do PV igual para todas as categorias.
3. Dose de N não considera temperatura nem tem teto ou custo.
4. ERA5 fica ~17% acima do pluviômetro de referência: a capacidade ainda pode estar alta. Correção pela ANA avaliada, não feita (ver histórico).
5. Propostas da revisão da projeção, na ordem: testar nos anos reais; dose de N com custo; trocar M calibrado por "aproveitamento" (praticado ÷ projetado); guardar a projeção de cada mês para medir o erro; balanço de estoque forrageiro.
6. O servidor não refaz as regras do histórico do lote (confia na conferência do app). O link do caderno é o segredo.

## Decisões que o Lucas pode rever

Tomadas pelo Claude, por delegação ou na implementação:
- Período de pastejo do piquete, não do lote (16 nov).
- Limiar de suplemento 0,3% (28% de capim a 1% do PV) em vez de "1% corta 40%" (16 nov).
- Global da fazenda usa só gado em piquete de pastejo. Lotação por módulo na Análise usa a composição de hoje. Ranking usa lotação de pasto quando houve suplemento. Com menos de 1 ano de registro, a "anual" é a do período registrado (a tela avisa).
- Quantis 20/50/80% e 10 anos nos cenários de chuva; FH linear, ET0 FAO-56 e balanço diário (o Lucas tinha pedido o mensal; o diário não perde as pancadas).
- Caderno: chuva em tabela própria com várias leituras por dia; link trocável; fuso America/Bahia; relato com mais de 120 dias recusado; máximo de 500 relatos novos por fazenda.
- Meta de 30 dias de descanso, igual para todos os capins e épocas; GMD que desconta a mistura de animais (21 dez).
- Link do caderno que muda sozinho; limites de data e peso; módulo vindo da cópia entra como "Sem adubação", M padrão (`M_REF`) e 5 dias de ocupação (24 dez).
- Diagnóstico (24 dez): o cliente vê, inclusive a observação escrita no campo; descanso em andamento só conta quando passa da média do pasto, ou de 30 dias se o gado ainda não voltou; alerta para degradado ou muito falhado com lotação acima da média da fazenda; aviso quando o diagnóstico tem mais de um ano; apagar tira todas as anotações daquele dia no pasto; aviso de fazenda repetida a menos de 300 m.
- "Braquiária do brejo" usa Tb de 16,5 °C. Se no campo o nome é da humidícola, é 15,5 °C (`tbOf`, em `src/lib/calc/projection.ts`).
- Grupo de importação de lotes deduzido de `created_at` (até 2 min entre lotes).
- Incluídos sem pedido: aviso de pesagem com mais de 45 dias; limpeza do nome do piquete que traz a área; módulo criado com o grupo da mesma pasta ou letra; GPS no mapa e no caderno.

## `reference/`

- `simulador/app.html`: protótipo aprovado como conceito, com **dados inventados**. Não vira o app. Funções já portadas para `src/lib/`.
- `simulador/test*.js`: testes de fluxo em jsdom, servem de especificação. Rodar de dentro de `reference/simulador/` com `npm install` e `node test5.js`.
- `telas/`: capturas do simulador.
