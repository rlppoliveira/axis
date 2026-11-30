# AXIS — Estado do desenvolvimento

Atualizado em 30 de novembro de 2026. O fluxo principal está implementado e foi desenvolvido com dados fictícios. A aplicação usa Flask, SQLite, Jinja e JavaScript.

| Fase                       | Estado                                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Auditoria               | Concluída. A arquitetura e os limites de acesso foram identificados antes da implementação.                                                                |
| 2. AI Router               | Implementado em modo local. Escolhe modelos Ollama elegíveis, reutiliza resultados e regista métricas de execução.                                         |
| 3. Impacto documental      | Implementado para um Jira e um DOCX por análise. Mostra secções candidatas e os excertos que sustentam a correspondência.                                  |
| 4. Revisão Word            | Implementada. O Microsoft Word aceitou e rejeitou inserções, substituições, títulos e subtítulos em ficheiros fictícios com Track Changes nativo.          |
| 5. Aprendizagem            | Implementada. Guarda original, proposta e versões aprovadas. Compara o texto e permite validar ou revogar orientação para o mesmo Jira.                    |
| 6. Conhecimento e pesquisa | Implementados com pesquisa textual no índice SQLite. Abrange histórico Jira importado, secções Word e referências confirmadas, dentro do respetivo âmbito. |
| 7. Confluence              | Fluxo independente validado no simulador, com aprovação, histórico e deteção de conflitos. A leitura Cloud foi testada com respostas simuladas.            |
| 8. Integração Jira e Docs  | Implementados o briefing automático, **Validate idea** e o fluxo **Prepare Documentation Updates** com revisão em Docs.                                    |
| 9. Avaliação e otimização  | Implementadas métricas, contexto mais curto, verificação de requisitos e confirmação adicional para propostas assinaladas.                                 |

## Revisão mais recente

- A avaliação distingue a confirmação antes do envio da mensagem apresentada após o envio. Verifica também se o texto conserva a indicação de versão prevista e se uma ação do sistema foi transformada numa instrução de verificação manual.
- As propostas Word preservam condições importantes do Jira. O texto enviado ao modelo filtra padrões conhecidos de instruções dirigidas à IA. Este controlo é limitado aos padrões reconhecidos e a revisão humana continua a ser necessária.
- Após o ajuste da variante portuguesa «verifique se», passaram os 48 testes de backend. O ensaio com `qwen3:4b` passou 9 de 9 gerações fictícias e reutilizou a cache em 9 de 9. O teste de integração do frontend passou antes desse último ajuste, que só alterou expressões regulares no Python.

## Limites e trabalho pendente

- O Jira real depende de um adaptador Atlassian autorizado. A publicação Confluence está disponível no simulador. O acesso Cloud real ainda precisa de credenciais e páginas autorizadas para validação.
- A seleção documental é textual. A comparação Word cobre texto, incluindo tabelas, e a sua classificação pode ser incerta quando há alterações ambíguas. A cobertura do conhecimento depende das fontes e dos lotes disponíveis.
- O benchmark usa três casos sintéticos. Avaliar documentos reais autorizados e casos adicionais é necessário para medir a qualidade fora dessas situações. A análise consolidada por release e a auditoria integral de guias continuam por validar.

## Verificação

- Backend: `python -m unittest discover -s tests -p test_app.py`
- Frontend: `npm test`
- Formatação: `npm run format:check`
- Ensaio com o Ollama local: `python scripts/evaluate-documentation.py --run --runs 3`
