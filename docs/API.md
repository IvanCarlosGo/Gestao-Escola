# API Assíduo — Aplicação móvel de registo de faltas

API JSON usada pela aplicação móvel para registar as faltas dos professores.
A aplicação web consulta, gere e exporta estes registos.

- **Base:** `http://<servidor>:3000/api`
- **Formato:** JSON em UTF-8 (`Content-Type: application/json`)
- **CORS:** aberto (`Access-Control-Allow-Origin: *`), para a versão web da aplicação; a API não usa cookies, só o token
- **Datas:** `AAAA-MM-DD` · **Horas:** `HH:MM` · **Fuso horário:** o da escola (`TZ`, por omissão `Atlantic/Cape_Verde`)
- **Coleção Insomnia:** [`docs/insomnia/assiduo-api.insomnia.json`](insomnia/assiduo-api.insomnia.json) — importe-a (*Import › From File*), escolha o ambiente **Local**, preencha `email`/`palavra_passe` e execute **Login** (o token é lido automaticamente da resposta).

## Autenticação

1. Faça login com o email e a palavra-passe de um utilizador criado em **Utilizadores** (aplicação web).
2. Guarde o `token` devolvido e envie-o em todos os pedidos:

```
Authorization: Bearer <token>
```

O token é válido durante **30 dias**. Quando expira, ou se a conta for desativada, a API responde `401` e a aplicação deve pedir login outra vez.
Depois de 5 tentativas de login falhadas, o email fica bloqueado durante 10 minutos (`429`).

### `POST /api/login`

```json
{ "email": "secretaria@escola.cv", "palavra_passe": "••••••••" }
```

Resposta `200`:

```json
{
  "token": "3.1796425778513.Yk1…",
  "expira_em": "2026-12-04T23:09:38.513Z",
  "utilizador": { "id": 3, "nome": "Maria Lopes", "email": "secretaria@escola.cv", "perfil": "secretaria", "perfil_nome": "Secretaria",
                  "escola": { "id": 1, "nome": "Escola Secundária Exemplo", "sigla": "ESE",
                              "logo": "/img/escolas/1-1730000000000.png", "cor": "#223C2F" } }
}
```

Se a escola do utilizador estiver suspensa no painel da plataforma, responde `403`.

`escola.logo` e `escola.cor` são a identidade da escola, definida no painel da plataforma: a aplicação usa-os para se apresentar com o logótipo e a cor da escola depois do login. `logo` é um caminho relativo ao servidor (junte-lhe o endereço base) ou `null` se a escola não tiver logótipo; `cor` é sempre uma cor `#RRGGBB` com bom contraste com texto branco.

### `GET /api/eu`

Devolve o utilizador do token. Útil para validar um token guardado ao abrir a aplicação.

### Palavra-passe por mudar

`utilizador.mudar_palavra_passe` (no login e em `/api/eu`) é `true` quando a palavra-passe foi definida por outra pessoa: numa conta nova, ou depois de um administrador a redefinir. Enquanto for `true`, todos os pedidos exceto `GET /api/eu` e `POST /api/palavra-passe` respondem `403` com `"codigo": "mudar_palavra_passe"`, e a aplicação deve pedir uma nova palavra-passe.

### `POST /api/palavra-passe`

```json
{ "atual": "••••••••", "nova": "••••••••" }
```

Resposta `200`: `{ "utilizador": { … } }` (com `mudar_palavra_passe: false`). Responde `400` se a atual estiver errada, se a nova tiver menos de 8 caracteres ou se for igual à atual.

## Consulta

### `GET /api/aulas-agora`

Professores com aula a decorrer neste momento, segundo o horário. É o ecrã principal da aplicação.

```json
{
  "data": "2026-11-05",
  "hora": "08:32",
  "dia_semana": "quinta",
  "dia_semana_nome": "Quinta-feira",
  "proxima_aula": null,
  "blocos": ["Bloco 1", "Bloco 2"],
  "aulas": [
    {
      "horario_id": 85,
      "professor_id": 1,
      "professor_nome": "Ana Sofia Martins",
      "disciplina_id": 1,
      "disciplina_nome": "Matemática",
      "turma_id": 1,
      "turma_nome": "10ºA",
      "sala": "S3B1",
      "bloco": "Bloco 1",
      "hora_inicio": "08:15",
      "hora_fim": "09:00",
      "minutos_restantes": 28,
      "tem_falta_hoje": false
    }
  ]
}
```

Quando não há aulas, `aulas` vem vazio e `proxima_aula` indica a hora da próxima aula do dia (ou `null`).

**Salas e blocos:** a sala `S3B1` é a sala 3 do bloco 1; `bloco` vem `"Bloco 1"`, ou `null` em salas sem bloco (ex: `S19`). `blocos` lista os blocos com aulas agora (para o filtro). Filtro opcional `?bloco=Bloco 1` (ou `?bloco=1`); `?bloco=sem` dá as aulas sem bloco.

### `GET /api/professores`

Professores ativos: `[{ "id": 1, "nome": "Ana Sofia Martins", "disciplinas": ["Matemática"] }]`

### `GET /api/horarios`

Aulas do horário semanal. Filtros opcionais: `professor_id`, `turma_id`, `dia_semana` (`segunda`, `terca`, `quarta`, `quinta`, `sexta`) e `bloco` (como em `/api/aulas-agora`). Cada aula traz `sala` e `bloco`.

### `GET /api/tempos`

Tempos do horário diário **da escola**, pela ordem do dia. Cada escola escolhe um modelo em **Definições › Horário da escola** ("Horário da Cidade da Praia" ou "Horário geral", aulas de 50 min, tarde a partir das 13:00) e pode ajustá-lo; por omissão usa o Horário geral (08:00–12:50 e 13:00–17:50).

`numero` é o número do tempo letivo no dia (`null` nos intervalos); `turno` é `manha` ou `tarde` (a tarde começa às 13:00).

```json
[
  { "numero": 1, "hora_inicio": "07:30", "hora_fim": "08:20", "intervalo": false, "turno": "manha" },
  { "numero": 2, "hora_inicio": "08:30", "hora_fim": "09:20", "intervalo": false, "turno": "manha" },
  { "numero": null, "hora_inicio": "10:20", "hora_fim": "10:40", "intervalo": true, "turno": "manha" },
  { "numero": 6, "hora_inicio": "13:00", "hora_fim": "13:50", "intervalo": false, "turno": "tarde" }
]
```

Uma aula do horário pode ocupar vários tempos seguidos (por exemplo `08:15`–`09:45`).

### `GET /api/motivos`

Lista sugerida de motivos: `["Doença", "Consulta médica", "Motivos pessoais", "Formação", "Assistência familiar", "Outro"]`

### `GET /api/faltas`

Faltas de um dia. Parâmetros opcionais: `data` (por omissão, hoje) e `professor_id`.

Para um intervalo use `de` e `ate` (`AAAA-MM-DD`, no máximo 31 dias), por exemplo as faltas da semana: `/api/faltas?de=2026-11-09&ate=2026-11-13`. A lista vem ordenada por data, professor e hora.

## Registo

### `POST /api/faltas`

| Campo | Obrigatório | Descrição |
|---|---|---|
| `professor_id` | sim | Professor ativo |
| `horario_id` | não | Aula do horário (de `/api/aulas-agora`). Liga a falta à aula e preenche as horas |
| `data_falta` | não | Por omissão, hoje |
| `tipo` | não | `falta` (por omissão) ou `atraso` |
| `hora_inicio`, `hora_fim` | não | `HH:MM`. Com `horario_id`, vêm da aula |
| `motivo` | não | Texto até 255 caracteres (ver `/api/motivos`) |
| `justificada` | não | `true` / `false` (por omissão `false`) |
| `observacoes` | não | Texto livre |

Exemplo, ao tocar num professor da lista "aulas agora":

```json
{ "professor_id": 1, "horario_id": 85, "motivo": "Doença" }
```

Resposta `201` com a falta criada:

```json
{
  "id": 42, "professor_id": 1, "professor_nome": "Ana Sofia Martins", "horario_id": 85,
  "data_falta": "2026-11-05", "hora_inicio": "08:15", "hora_fim": "09:00",
  "tipo": "falta", "origem": "aula", "motivo": "Doença", "justificada": false, "observacoes": null,
  "criado_em": "2026-11-05 08:32:10"
}
```

**Pedidos repetidos são seguros:** se a mesma falta já existir (mesmo professor, data e aula), a API responde `409` com `falta_id` e não cria outra. Assim a aplicação pode reenviar quando a rede falha.

### `DELETE /api/faltas/:id`

Anula uma falta registada por engano (o "Desfazer" da aplicação). Responde `204` sem corpo.

Só é possível anular faltas **dos últimos 7 dias** e **ainda não justificadas**; nos outros casos responde `409` com a explicação, e a falta gere-se no site da escola.
As faltas de coordenação (2 tempos) e de convocatória (1 dia) são registadas pela secretaria no site (`origem`: `coordenacao` / `convocatoria`) e também não podem ser anuladas pela aplicação.

## Erros

Todas as respostas de erro têm o formato `{ "erro": "mensagem" }` (às vezes com `detalhes`).

| Código | Quando |
|---|---|
| `400` | Dados inválidos ou JSON mal formado (`detalhes` lista os problemas) |
| `401` | Sem token, token inválido/expirado, conta desativada ou escola suspensa |
| `403` | Login de um utilizador cuja escola está suspensa |
| `404` | Professor, aula, falta ou endpoint inexistente |
| `409` | Falta já registada, ou falta que já não pode ser anulada |
| `429` | Demasiadas tentativas de login |
| `500` | Erro interno |

## Teste rápido (curl)

```bash
TOKEN=$(curl -s -H 'Content-Type: application/json' \
  -d '{"email":"admin@escola.cv","palavra_passe":"…"}' \
  http://localhost:3000/api/login | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/aulas-agora

curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"professor_id":1,"horario_id":85,"motivo":"Doença"}' \
  http://localhost:3000/api/faltas
```
