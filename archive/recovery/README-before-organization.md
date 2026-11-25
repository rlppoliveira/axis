# Jira Tracker — Flask + React

O backend original foi recuperado em `app.py`, preservando as rotas e os fluxos de notas, rascunhos, revisão, comentários, transições, hierarquia, histórico e documentação Word.

## Arrancar neste computador

Foi preparado um Python portátil dentro do workspace, sem alterar o Python do sistema:

```powershell
cd C:\workspace
.\.tools\python\python.exe app.py
```

A API fica em `http://127.0.0.1:5055`. Pode confirmar o funcionamento em `/api/config` e `/api/issues`. Terminar com Ctrl+C.

Noutro ambiente Python 3.10+:

```powershell
python -m pip install -r requirements.txt
python app.py
```

## Dados fictícios

O modo de demonstração está ativo por defeito (`JIRA_DEMO_MODE=1`). O adaptador `demo_jira.py` simula a API Jira, incluindo filtros, comentários, transições e histórico. Não faz pedidos de rede. As escritas de comentários e estados passam pelas mesmas revisões e confirmações da aplicação, mas alteram apenas dados fictícios.

Os tickets simulados persistem em `local-data/jira-demo.sqlite3`. Notas, rascunhos e preferências persistem separadamente em `local-data/demo-tracker.db`. Os documentos ficam em `local-data/demo-documentation-drafts`. O modo real mantém o seu caminho original `tracker.db`; variáveis de ambiente explícitas podem substituir estes caminhos.

`/api/config` devolve `demoMode: true` e uma mensagem de demonstração. O campo `connected: true` indica que o adaptador local está pronto para as rotas existentes; não representa uma ligação ao Atlassian. O frontend React deve apresentar essa mensagem e identificar as publicações como simulações quando `demoMode` for verdadeiro. Links `jira-demo.invalid` são identificadores fictícios, não um site Jira navegável.

## Frontend React

O frontend deste tracker não foi fornecido. Não foi substituído nem foi alterado o frontend de outro projeto existente no workspace.

O Flask serve o build React em `frontend/dist` (incluindo assets e rotas de navegação). Para um build noutro local, definir `FRONTEND_DIST` com o caminho absoluto. O template original `templates/index.html` também é suportado quando existir. Se nenhum estiver disponível, `/` responde com uma mensagem clara e código 503; as APIs continuam disponíveis.

Em desenvolvimento, usar o servidor React com proxy das rotas `/api`, `/auth` e `/oauth` para `http://127.0.0.1:5055`. Preservar o Host (`changeOrigin: false` no Vite) para a verificação de origem. Obter o `csrfToken` de `/api/config` e enviá-lo no header `X-CSRF-Token` nas escritas, mantendo o cookie de sessão, incluindo seguimento e desconexão.

## Integrações opcionais

- **Jira real:** requer o módulo original `atlassian_oauth.py`, a respetiva configuração e `JIRA_DEMO_MODE=0`. O módulo não foi fornecido; não foram inventadas credenciais nem uma nova implementação OAuth.
- **Propostas de documentação por IA:** mantêm Ollama local e o módulo original `documentation_review.py`, também em falta. A indisponibilidade deste módulo produz um erro controlado. Os testes usam respostas simuladas do modelo.
- **Atualização automática do índice Word:** mantém a dependência de Microsoft Word/COM no Windows. Os testes desta etapa simulam essa automação; a inspeção e geração de alterações OOXML são testadas com documentos temporários.

## Verificar

```powershell
.\.tools\python\python.exe -m unittest discover -s tests -v
.\.tools\python\python.exe -m py_compile app.py demo_jira.py
```

Os testes usam bases e documentos temporários, proíbem acesso à rede e verificam o contrato JSON das rotas, filtros, persistência, controlo de versões, revisão de comentários e estados, elegibilidade de documentação, alterações Word e encaminhamento do build React. Não constituem validação visual da interface React nem integração real com Atlassian/Ollama/Word.

A cópia intacta do ficheiro recebido está em `repair/app.original.txt`. `repair/restore.py` regista a recuperação inicial da indentação e dos operadores; não deve ser executado novamente sobre a versão corrigida, pois não inclui as alterações posteriores.

A pasta `jira-tracker/` contém o protótipo Node da primeira tentativa e não é a aplicação Flask corrigida. O ponto de entrada correto é o `app.py` na raiz.
