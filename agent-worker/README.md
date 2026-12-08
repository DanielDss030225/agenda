# Agente Bizu com Groq GPT-OSS 120B

Este Worker mantém a chave da Groq no servidor, valida o token Firebase e encaminha as mensagens e chamadas de ferramenta do GPT-OSS 120B (`openai/gpt-oss-120b`). O app executa operações controladas na conta Firebase autenticada: consultar, criar, editar e excluir eventos e transações; calcular resumo financeiro; marcar itens como pagos/concluídos; consultar e alterar a escala; listar, adicionar e remover produtos do carrinho; consultar, definir e remover o orçamento do carrinho; e navegar entre telas. A exclusão de produtos do carrinho usa o ID retornado pela listagem. O orçamento é comparativo/visual e não bloqueia a inclusão de produtos. O app busca os registros localmente e envia ao modelo somente os resultados necessários para responder ou executar o pedido; as gravações são feitas pelo cliente autenticado na conta do próprio usuário.

Exclusões de eventos/transações e alterações da escala pedem confirmação no app. Para séries recorrentes, o agente pergunta se a ação vale para a série inteira ou só para uma ocorrência.

## Publicar

Na pasta `agent-worker`, configure a chave da Groq como segredo e publique:

```powershell
npx wrangler secret put GROQ_API_KEY
npx wrangler deploy
```

O nome `agenda-ai` gera o endereço `https://agenda-ai.viewgoagenda.workers.dev`, já configurado no `agent.html`.

O Worker permite o domínio público `www.agenda.viewgo.com.br` e sua variante sem `www`, além de endereços locais para desenvolvimento. Ajuste `ALLOWED_ORIGINS` em `wrangler.toml` se o domínio do app mudar.
