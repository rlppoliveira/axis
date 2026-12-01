# Jira Tracker

Aplicação Flask com a interface HTML/CSS/JavaScript fornecida, pronta para trabalhar com dados fictícios sem acesso ao Atlassian.

## Arrancar neste computador

```powershell
cd C:\workspace\jira-tracker
.\start.ps1
```

Abrir **http://127.0.0.1:5055**. Terminar com Ctrl+C. O script usa primeiro `.venv`, depois o Python portátil já preparado em `C:\workspace\.tools\python`, e finalmente o Python do sistema.

Para instalar noutro ambiente com Python 3.10 ou superior:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\start.ps1
```

Não é necessário executar npm para usar a aplicação. O Flask serve a página e todos os recursos, incluindo DOMPurify e os ícones. O frontend não depende de fontes externas.

## Estrutura

| Caminho                             | Função                                                               |
| ----------------------------------- | -------------------------------------------------------------------- |
| `app.py`                            | Servidor Flask, API, persistência e processamento de documentos      |
| `demo_jira.py`                      | Simulação local da API Jira, sem pedidos de rede                     |
| `templates/index.html`              | Página renderizada pelo Flask                                        |
| `static/app.js`, `static/style.css` | Interface fornecida, corrigida e formatada                           |
| `static/vendor/`                    | DOMPurify e respetiva licença                                        |
| `tests/`                            | Testes Python e integração da interface com Flask                    |
| `scripts/vendor-assets.cjs`         | Atualização da cópia local de DOMPurify                              |
| `local-data/`                       | Bases SQLite, documentos gerados e logs locais                       |
| `archive/node-prototype/`           | Protótipo Node anterior, incluindo os seus dados preservados         |
| `archive/source-snapshots/`         | Cópias intactas dos ficheiros recebidos                              |
| `archive/recovery/`                 | Original de `app.py`, script de recuperação e documentação histórica |

Os novos ficheiros usam JavaScript diretamente e templates Jinja; não incluem componentes React. A aplicação continua a suportar um futuro build React em `frontend/dist`, ou noutro caminho definido por `FRONTEND_DIST`. Quando existe, esse build tem prioridade sobre o template Flask.

## Demonstração e dados locais

Os filtros rápidos **All / Open / In progress / Testing / Ready / Closed** seguem a barra de referência. **Testing** inclui QA/UAT sem depender do papel de BA; **Ready** inclui estados cujo nome começa por Ready. Os restantes estados mantêm a categoria Jira (Open, In progress ou Closed), incluindo bloqueados e estados personalizados. Estes grupos usam regras de nome para Testing/Ready; não representam uma descoberta do significado de workflows arbitrários. Há sempre um grupo de fallback, mesmo quando não existe estado/categoria.

O botão **Filtros** reúne estado exato, sprint, pessoa e âmbito de responsáveis. O seletor de estado descobre automaticamente todos os estados presentes nos tickets carregados, com nomes originais e contagens. Novos estados aparecem ao atualizar a lista; tickets sem estado têm **No status provided**. Cada ticket pertence a exatamente uma opção de estado e a um grupo rápido. **All** remove a seleção de estado/grupo; pesquisa, papel e sprint continuam aplicados. O alerta BA mantém o seu atalho próprio.

Esta cobertura corresponde aos tickets devolvidos pela API, respeitando permissões, projetos, pessoa, pesquisa e sprint. Não inclui estados sem tickets carregados nem tickets fora da consulta atual (que mantém o limite original de criação desde 2025-01-01). A lista de transições para alterar um ticket é uma funcionalidade distinta.

`JIRA_DEMO_MODE=1` está ativo por defeito. A interface identifica os dados como fictícios. Comentários e alterações de estado exigem revisão e confirmação, mas são simulados localmente. Os links fictícios abrem detalhes locais.

- `local-data/demo-tracker.db`: notas, rascunhos, seguimento e preferências.
- `local-data/jira-demo.sqlite3`: comentários, estados e histórico dos tickets simulados.
- `local-data/demo-documentation-drafts/`: documentos gerados.

As bases existentes foram preservadas. Os testes usam bases temporárias. As bases do protótipo Node ficam arquivadas separadamente; os seus dados não foram convertidos para o esquema Flask.

Pode copiar `.env.example` para `.env` para alterar a porta ou a configuração. `TRACKER_DB_PATH`, `JIRA_DEMO_DB_PATH` e `DOCUMENTATION_DRAFTS_PATH` permitem definir caminhos alternativos. `/api/config` fornece `demoMode` e o token CSRF; pedidos de escrita enviam esse token com o cookie da sessão.

## Integrações opcionais ainda em falta

O painel lateral é uma coluna integrada no workspace. Em **Notes**, pode guardar uma nota privada ou preparar o texto (incluindo notas já guardadas) para revisão e publicação como comentário. Em **Edit ticket**, os campos são descobertos por `editmeta` e as transições pelo workflow do ticket. As escritas voltam a verificar permissões e campos disponíveis; conflitos com valores alterados desde a abertura devolvem erro 409. Este controlo compara os valores antes de enviar, sem garantir atomicidade contra edições simultâneas no Jira remoto.

Os campos simples têm controlos próprios. Valores complexos usam JSON para preservar dados e formatação; ações que não pertencem à edição de campos, como anexos, worklogs, ligações, mover ou eliminar tickets, continuam disponíveis através de **Open ticket in Jira**. A aplicação não implementa todas as operações do Jira. O adaptador real deverá fornecer `jira_api_edit_issue(issue_key, fields)` para PUT `/rest/api/3/issue/{key}`, além das funções de leitura/comentários/transições existentes, usando a identidade OAuth do utilizador, sem ignorar permissões. Sem esse método, a edição aparece desativada. A integração real ainda não foi validada.

- **Atlassian real:** requer o módulo original `atlassian_oauth.py`, configuração OAuth e `JIRA_DEMO_MODE=0`. Esse módulo não foi fornecido.
- **Propostas automáticas de documentação:** usam o AI Router e requerem Ollama local com um modelo elegível.
- **Atualização automática do índice Word:** depende de Microsoft Word/COM no Windows. Se a atualização estiver indisponível, o rascunho fica disponível com as revisões e um aviso para atualizar os campos no Word.

## Verificar e manter

```powershell
# Neste workspace; noutro ambiente usar o Python da instalação local.
..\.tools\python\python.exe -m unittest discover -s tests -v

# Ferramentas de desenvolvimento do frontend (Node 24.14+).
npm ci
npm run check
npm test
npm run format:check
```

`npm test` inicia um Flask temporário e verifica, com jsdom, carregamento sem OAuth, pesquisa, seguimento, notas, comentários simulados, estados, configurações e sanitização de conteúdo. Não substitui uma validação visual num navegador. Os testes Python bloqueiam rede externa e verificam API, versões, revisões, persistência, filtros e documentos Word.

Para atualizar a cópia vendorizada após atualizar DOMPurify no lockfile, executar `npm run vendor`. Para formatar o frontend, executar `npm run format`. As versões das ferramentas ficam fixadas em `package-lock.json`.

Os ficheiros em `archive/` são referências históricas: não são pontos de entrada da aplicação e as suas instruções antigas não devem ser usadas para arrancar a versão atual.

## AXIS Intelligence — Phase 6

O separador AI utiliza `intelligence.py` e `static/intelligence.js`. Abrir tickets ou separadores não chama o modelo. As ações (Smart Summary, comentários, requisitos, riscos, próximos passos, documentação e Ask AXIS) geram propostas locais apenas ao clicar em Generate.

Selecione as fontes e use Preview selected context para inspecionar o conteúdo antes da geração. Notas privadas, emails e reuniões exigem seleção e autorização explícitas, verificadas também no servidor. Referências externas incluem apenas os metadados e anotações locais disponíveis. O limite de contexto é aplicado antes da chamada ao modelo; comentários e histórico mostram os limites de cobertura.

As propostas guardam versão, original, texto sugerido, diferenças, justificação, excertos verificáveis, fontes, modelo e data. Pode editar, guardar, aprovar, rejeitar ou regenerar. A aprovação corresponde ao texto e destino revistos. Comentários aprovados passam por uma segunda revisão com identificação do ticket e confirmação de publicação. Alterações nas fontes bloqueiam a publicação. Resultados incertos ficam identificados e não são repetidos automaticamente.

Descrições e estados são preparados nos editores Jira existentes para confirmação final, que verificam o valor original e as permissões disponíveis. Descrições com formatação rica exigem edição manual para preservar essa estrutura. Propostas de documentação ficam guardadas localmente; não existe publicação automática para Word ou Confluence. O estado da proposta AI acompanha publicações de comentários; os restantes destinos mantêm o estado de aprovação, sem alegar publicação.

**Intelligence settings** permite desativar a IA ou ações individuais, ajustar o limite de contexto e a duração da cache e, opcionalmente, indicar um modelo instalado. Em `auto`, o Router escolhe entre os modelos locais configurados. Para _Gap Analysis_, _Identify Risks_ e _Identify Missing Requirements_, dá preferência aos modelos classificados como avançados. A pré-visualização de fontes é calculada em Python.

O Router opera em **Local Only**. Consulta o catálogo do Ollama em `127.0.0.1:11434` antes de enviar contexto e só considera modelos instalados com capacidade de geração e sem destino remoto declarado. A cache depende das fontes, do modelo instalado e da versão do prompt. **Regenerate** ignora a cache. O orçamento de contexto usa uma estimativa conservadora e reserva 2.200 tokens de saída por tentativa. O histórico SQLite `ai_executions` guarda os últimos 1.000 registos com motivo, duração, estado e contagens de tokens disponíveis, sem copiar prompts ou respostas.

Opcionalmente, define `AXIS_LOCAL_MODELS` com um objeto JSON, por exemplo `{"qwen3:4b":{"context":16384,"tier":"standard"}}`. O campo `context` é o limite de tokens permitido para esse modelo e `tier` aceita `standard` ou `advanced`. `AXIS_AI_MAX_RETRIES` aceita 0 a 2 tentativas adicionais e tem valor predefinido 0. Com tentativas adicionais autorizadas, o Router pode tentar outro modelo local elegível. `AXIS_AI_TASK_SECONDS` limita cada tarefa (90 segundos por omissão, de 1 a 300). `AXIS_DOCUMENTATION_BATCH_SECONDS` limita a execução de IA do lote (180 segundos por omissão, de 1 a 600).

Os testes automáticos usam respostas estruturadas simuladas e bases temporárias. Incluem fontes, consentimento, cache, aprovação, conflitos, publicação demo, evidências inválidas e resultados incertos. Não validam permissões Atlassian reais.

## Formatação consistente

`npm run format` formata o frontend e a documentação com Prettier e o Python com Ruff. `npm run format:check` verifica ambos sem alterar ficheiros. Instale as ferramentas Python com `python -m pip install -r requirements-dev.txt`. O script encontra o Python da `.venv` ou o portátil deste workspace; pode selecionar outro com `TRACKER_TEST_PYTHON`. `.editorconfig` define UTF-8, finais de linha LF e indentação; `pyproject.toml` fixa as convenções Python. Arquivos históricos, dados locais e dependências vendorizadas ficam excluídos.

## Análise de impacto documental

No separador **Docs** de um ticket, abre **Documentation impact**, seleciona um ficheiro `.docx` e clica em **Analyze impact**. O AXIS inspeciona o corpo do documento e sugere até cinco secções para rever, mostrando excertos do Word e dos campos Jira que sustentam a correspondência. A análise usa pesquisa por termos em Python. Uma correspondência com o Jira não confirma impacto funcional nem publicação. Se a evidência for insuficiente, o relatório indica essa limitação.

Para atualizar um guia, usa **Docs → Update User Guide** ou **Documentation → Update User Guide**. No dashboard, filtra e seleciona os tickets, revê a seleção e escolhe um DOCX existente ou uma versão guardada. **Select All** abrange todos os tickets elegíveis que correspondem aos filtros após carregar as páginas do Jira. Podes ajustar a secção, a operação e o texto de cada proposta, excluir alterações e adicionar edições manuais. **Prepare manual changes** abre o mesmo editor sem executar o modelo.

Para trabalhar numa release, escolhe **Project** e **Release** no mesmo dashboard. O relatório verifica correspondências com as secções do guia para os primeiros 100 tickets visíveis da versão e para os tickets do lote selecionados além desse intervalo. Confirma as datas e o estado de produção com evidência própria.

`AXIS_DOCUMENTATION_BATCH_LIMIT` (5 por omissão, de 1 a 10) define o tamanho de cada lote. Para seleções maiores, o AXIS guarda o guia e a seleção, mostra o progresso por lote e permite pausar após o lote atual ou repetir um lote com erro. Cada lote tem o seu plano e revisão Word. A **Review Queue** está no dashboard e **Version History** abre na mesma página.

Em **Documentation → Audit Documentation**, escolhe o guia e indica os tickets que sustentam a verificação. A auditoria sinaliza secções vazias, níveis de títulos em falta, texto repetido, possíveis contradições ou lacunas e afirmações sobre produção que precisam de evidência. Podes obter os relatórios sem IA, preparar alterações no editor ou gerar uma cópia para edição manual no Word. Usa **Review Queue** para retomar planos pendentes e **Version History** para consultar as revisões e versões aprovadas.

**Create Word review copy** reúne as operações incluídas num só DOCX com Track Changes e comentários Jira. O AXIS assinala operações estruturais que é preciso fazer no Word. Usa **Word review history** para voltar ao plano ou descarregar a cópia. Depois de resolver as revisões no Word, usa **Approve Word version and compare** para importar a versão final. Podes reutilizar uma versão aprovada como fonte do plano seguinte.

A estrutura extraída e o relatório ficam guardados em SQLite. Uma análise com o mesmo conteúdo reutiliza a extração por hash. Alterações nos campos Jira usados ou no ficheiro produzem um novo relatório. O processo não grava o ficheiro original, não cria alterações no Word e não chama um modelo. O fluxo existente de cópias Word para revisão continua disponível separadamente.

Em cada relatório, abre **Prepare Word review**, seleciona novamente o mesmo DOCX e escolhe a secção e o tipo de alteração. Introduz o texto proposto e, se útil, indica o motivo. **Create review copy** guarda uma cópia independente com Track Changes nativo e um comentário com a referência Jira. No Word, podes aceitar, rejeitar ou editar a proposta. AXIS verifica o hash do ficheiro e os campos Jira usados no relatório antes de gerar a cópia. A substituição de parágrafos com hiperligações, campos ou formatação direta mista é feita no próprio Word.

Em cada cópia de revisão, **Approve Word version and compare** regista o DOCX final depois de resolveres as revisões no Word e confirmares a aprovação. O AXIS guarda o original (V1), a proposta (V2) e as versões finais aprovadas (V3). Revisões antigas podem pedir o original exato para reconstruir o ciclo. A comparação analisa texto do corpo do documento e de tabelas, incluindo casos em que a decisão sobre uma alteração continua incerta.

O AXIS compara V1, V2 e V3 para identificar alterações de texto, títulos, localização e formatação direta. As diferenças relevantes podem originar candidatos pendentes. Em **Approve Word version and compare**, podes editar, validar, rejeitar, revogar ou substituir orientação. Regras funcionais exigem confirmação explícita ou uma citação Jira atual e autorizada.

Em **Related → Learning Memory**, podes consultar os candidatos e abrir a revisão de origem. O fluxo **Update User Guide** recupera orientação validada e relevante para o Jira, guia ou âmbito aplicável. Usa **Learning scope labels** para indicar produto, área de negócio ou tipo de documento. Um âmbito de documento acompanha o histórico das versões guardadas. A aprovação de um documento e a validação da aprendizagem são ações distintas.

## Pesquisa de conhecimento

No separador **Related**, abre **Validate idea** para procurar soluções e documentação relacionadas. Em **Jira history**, usa **Import next batch** para avançar até 30 tickets de cada vez no projeto do ticket aberto. **Restart from recent issues** volta à primeira página e atualiza as entradas cujo conteúdo mudou. Também podes iniciar a pesquisa com uma secção de um relatório em **Docs → Find related evidence**.

A pesquisa usa o índice lexical FTS5 do SQLite. Mostra excertos e proveniência de Jiras importados com acesso atual, secções Word e referências confirmadas. Os documentos e a aprendizagem de Word ficam no âmbito do ticket a que foram associados. Confirmar uma referência local não equivale a uma verificação independente. O estado de workflow e as versões alvo do Jira aparecem separados da evidência de implementação ou publicação. A cobertura depende das fontes locais e dos lotes importados.

Em **Related → Validate idea → Index documentation source**, podes indexar uma versão autorizada de um guia, nota de versão, regra funcional, implementação anterior, relação funcional ou registo de verificação em produção. Escolhe um DOCX, Markdown ou texto UTF-8, ou cola um excerto autorizado. A pesquisa fica limitada ao projeto e o AXIS verifica o acesso ao Jira de origem. A referência, a versão e o âmbito distinguem funcionalidades standard do Clarity e customizações organizacionais. Retirar uma fonte remove-a da pesquisa ativa e mantém o histórico.

**Update User Guide** recupera automaticamente excertos relevantes antes de propor alterações. A pesquisa combina FTS5 com relações Jira explícitas. O plano valida novamente o acesso e as versões antes de gerar a revisão Word. Notas de versão Broadcom e estados Jira servem como contexto. Para fundamentar uma afirmação de produção, é necessário um registo de verificação aplicável.

O separador **AI** apresenta um briefing factual ao abrir. Usa os dados disponíveis no Jira e as evidências relacionadas no índice local. A geração de propostas fica em **Advanced proposal tools**. Também podes usar **Validate idea** na área principal antes de abrir ou criar um ticket. A pesquisa na área principal usa apenas histórico Jira disponível no projeto escolhido.

Nos relatórios de impacto documental, **Prepare Documentation Updates** prepara uma proposta local para a secção selecionada. A proposta inclui a secção Word e as evidências Jira disponíveis, e aparece em **Documentation proposals**. Depois de rever e aprovar o texto, podes transferi-lo para o formulário de revisão Word. A criação da cópia com Track Changes continua a ser uma ação separada.

## Revisão independente de páginas Confluence

Em **Docs → Confluence page reviews**, carrega a página de demonstração `101`. Podes ler a estrutura, substituir um parágrafo simples, acrescentar texto a uma secção ou propor um novo heading. Revê as diferenças, aprova o rascunho e confirma a publicação no simulador. O histórico pode ser comparado com a versão atual. Uma mudança na versão ou no conteúdo da página obriga a preparar outro rascunho. O histórico Confluence tem registos e versões próprios.

O modo `cloud` é opcional e permite apenas leitura das páginas autorizadas pela conta configurada e por `AXIS_CONFLUENCE_PAGE_IDS`. A configuração é feita no servidor com as variáveis em `.env.example`. Os rascunhos e as aprovações ficam locais. A publicação neste release está disponível no simulador.

## Avaliação local das propostas Word

`python scripts/evaluate-learning.py --run` prepara uma revisão fictícia e compara a resposta local a um segundo Jira com a mesma evidência, antes e depois de validar a orientação. Verifica a regra funcional, a secção, a cobertura, a terminologia e a consistência. Os indicadores de correção contam falhas na grelha do teste.

`python scripts/evaluate-documentation.py --run` executa casos fictícios em bases temporárias. Usa `--runs 3` para gerar três novas respostas por caso e `--show-drafts` para ler essas propostas fictícias. Mede cobertura de requisitos, duração, os tokens reportados pelo Ollama e a reutilização do resultado. Um resultado aquém dos critérios é indicado separadamente dos erros técnicos.

As propostas de Word partem da secção e dos excertos relevantes. Uma verificação por termos assinala possíveis omissões de timing, quantidades e restrições e pode pedir uma confirmação adicional ao aprovar. **Insert excerpt** permite recuperar o texto Jira assinalado dentro da proposta editável. A confirmação fica vinculada ao texto e à evidência da proposta. Esta verificação ajuda a orientar a revisão e tem limites na deteção de paráfrases e de contradições.

Em **Intelligence settings → Execution metrics**, podes consultar as contagens de execução, duração e tokens que o modelo reportou, além dos resultados agregados dos ciclos Word. Os valores são agregados e não incluem os textos dos documentos.

## Diagnóstico do Ollama

A integração requer o serviço Ollama disponível em `http://127.0.0.1:11434` e um modelo local instalado. A configuração predefinida é `auto`, que usa `qwen3:4b` (ou `LOCAL_DOCUMENTATION_MODEL`) quando não existe um registo de modelos.

Depois de instalar a aplicação Windows oficial e a iniciar, `ollama list` mostra os modelos instalados. `ollama pull qwen3:4b` descarrega o modelo predefinido, se necessário. `ollama serve` inicia o serviço pela linha de comandos quando a aplicação Ollama não o está a executar. Estes comandos não são executados automaticamente pelo AXIS.

As mensagens distinguem serviço inacessível, tempo limite, pedido rejeitado e resposta inválida. As propostas usam `think: false`, fontes limitadas pelo esquema JSON e transições apenas para ações de estado. Respostas truncadas são rejeitadas; citações continuam a exigir correspondência exata com as fontes.

Para executar um teste real do modelo, apenas com dados fictícios e uma base temporária, use `python scripts/check-local-ai.py --run`. O teste pede resumo, comentário e sugestão de estado; não aprova nem publica propostas. Não faz parte dos testes offline e consome processamento local. A qualidade factual deve continuar a ser revista por uma pessoa.
