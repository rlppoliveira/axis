# Jira Tracker — demonstração local

Continuação funcional baseada nos fluxos do backend Python fornecido. Os dois projetos (ORBIT e NOVA), as quatro pessoas e os 15 tickets são inteiramente fictícios. Não é necessário ter conta Atlassian, credenciais ou acesso à Internet.

## Executar

Requer Node.js 24 ou superior. Não é necessário instalar pacotes.

```powershell
cd C:\workspace\jira-tracker
node server.mjs
```

Abrir http://127.0.0.1:5055. Para terminar, usar Ctrl+C no terminal. Para outra porta: `$env:PORT = '5056'` antes de iniciar. O SQLite incluído no Node pode emitir um aviso de funcionalidade experimental.

## Funcionalidades

- Pesquisa por chave/título e filtros por projeto, estado e visibilidade (os meus tickets / toda a equipa).
- Acompanhamento, próxima ação e data de seguimento; indicação de seguimentos em atraso.
- Detalhe do ticket, relações pai/filhos, notas pessoais editáveis e comentários fictícios.
- Rascunhos de comentários com proposta opcional de estado, revisão e confirmação de uma simulação local.
- Histórico de estados e proteção contra repetição de uma simulação ou gravação a partir de uma versão desatualizada.
- Fila manual de documentação para tickets Done com etiqueta documentation (exceto subtarefas), estado de revisão e referência obrigatória ao documento/secção ao concluir.
- Exportação JSON dos dados de demonstração.

Os dados são criados no primeiro arranque em `local-data/demo.sqlite` e persistem entre sessões. Os contadores resumem sempre os tickets do utilizador fictício Alex Martins; os filtros aplicam-se à lista. A vista «Os meus tickets» inclui responsável, BA ou reporter. As datas de seguimento são comparadas com o dia atual em Europe/Lisbon; os exemplos partem de novembro de 2026.

## Relação com o código original

O ficheiro recebido foi preservado integralmente em `reference/original-backend.txt`. A cópia colada perdeu indentação e alguns operadores; não constitui um módulo Python executável. Os templates, o módulo `atlassian_oauth` e o módulo de revisão de documentação também não foram fornecidos. O ambiente disponível não tinha Python instalado.

Por isso esta demonstração é uma implementação local separada em Node.js e SQLite, inspirada nos fluxos originais, e não uma recuperação integral nem uma API compatível com todas as rotas Flask. Nenhuma ação envia pedidos a Atlassian. As transições de estado da demo são simplificadas e não representam permissões ou workflows reais de Jira.

A geração e revisão de ficheiros Word, integração Ollama, anexos e OAuth do backend original não estão implementadas nesta versão. A documentação é uma fila manual, explicitamente identificada na interface. Uma futura integração deve recuperar os ficheiros Python originais e ligar um adaptador de dados real aos fluxos acordados.

## Verificação

```powershell
node --test
```

Os testes usam bases temporárias e verificam persistência, concorrência, revisão de rascunhos, simulação sem duplicados, elegibilidade de documentação e validação dos pedidos. O servidor escuta apenas em loopback. Não deve ser exposto como serviço partilhado; não tem autenticação multiutilizador.

Validação desta entrega: os três testes de integração passaram, assim como a verificação de sintaxe do JavaScript e a resposta HTTP da página. A validação visual/interativa no navegador ficou por concluir porque a automação do navegador disponível não aplicou a navegação de forma fiável.
