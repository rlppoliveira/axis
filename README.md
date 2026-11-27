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
- **Propostas automáticas de documentação:** requerem Ollama local e o módulo original `documentation_review.py`, também não fornecido. A aplicação apresenta um erro controlado quando indisponível.
- **Atualização automática do índice Word:** depende de Microsoft Word/COM no Windows. A inspeção e alteração OOXML são testadas; a automação Word e o modelo local são simulados nos testes.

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

Intelligence settings permite desativar a IA ou ações individuais, escolher um modelo Ollama já instalado, definir o limite de contexto e a duração de cache. O único fornecedor implementado é o Ollama local em `127.0.0.1:11434`. A cache usa ação, instruções, modelo, versão do prompt e impressões digitais das fontes. Regenerate ignora a cache. A app continua disponível quando a IA está desligada ou o modelo está indisponível.

Os testes automáticos usam respostas estruturadas simuladas e bases temporárias. Incluem fontes, consentimento, cache, aprovação, conflitos, publicação demo, evidências inválidas e resultados incertos. Não validam permissões Atlassian reais.

## Formatação consistente

`npm run format` formata o frontend e a documentação com Prettier e o Python com Ruff. `npm run format:check` verifica ambos sem alterar ficheiros. Instale as ferramentas Python com `python -m pip install -r requirements-dev.txt`. O script encontra o Python da `.venv` ou o portátil deste workspace; pode selecionar outro com `TRACKER_TEST_PYTHON`. `.editorconfig` define UTF-8, finais de linha LF e indentação; `pyproject.toml` fixa as convenções Python. Arquivos históricos, dados locais e dependências vendorizadas ficam excluídos.

## Diagnóstico do Ollama

A integração não instala nem inicia o Ollama. O serviço deve estar disponível em `http://127.0.0.1:11434` e o modelo escolhido em Intelligence settings deve estar instalado. Sem configuração guardada, o modelo é `qwen3:4b` (ou `LOCAL_DOCUMENTATION_MODEL`).

Depois de instalar a aplicação Windows oficial e a iniciar, `ollama list` mostra os modelos instalados. `ollama pull qwen3:4b` descarrega o modelo predefinido, se necessário. `ollama serve` inicia o serviço pela linha de comandos quando a aplicação Ollama não o está a executar. Estes comandos não são executados automaticamente pelo AXIS.

As mensagens distinguem serviço inacessível, tempo limite, pedido rejeitado e resposta inválida. As propostas usam `think: false`, fontes limitadas pelo esquema JSON e transições apenas para ações de estado. Respostas truncadas são rejeitadas; citações continuam a exigir correspondência exata com as fontes.

Para executar um teste real do modelo, apenas com dados fictícios e uma base temporária, use `python scripts/check-local-ai.py --run`. O teste pede resumo, comentário e sugestão de estado; não aprova nem publica propostas. Não faz parte dos testes offline e consome processamento local. A qualidade factual deve continuar a ser revista por uma pessoa.
