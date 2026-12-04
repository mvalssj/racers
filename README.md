# 🏁 Racers

Jogo de corrida 3D multiplayer interno: os carros são os dos colegas e as pistas são as unidades da empresa.

- **Servidor:** Python + Flask + Flask-SocketIO (salas em tempo real), SQLite
- **Cliente:** Three.js no navegador, sem instalar nada
- **Conteúdo:** um arquivo JSON por carro, pista e torneio, sem mexer em código

## Rodar localmente

```bash
pip install -r requirements.txt
python app.py            # http://localhost:5000
```

Crie uma conta em `/register`. Para testar o multiplayer, abra uma segunda janela anônima com outra conta.

## Controles

| Tecla | Ação |
|---|---|
| ↑ / W | acelera |
| ↓ / S | freia e dá ré |
| ← → / A D | esterça |
| Espaço | freio de mão (drift) |
| R | volta para a pista |
| C | troca a câmera |
| M | liga/desliga o som |
| B | indicador de frenagem (para iniciantes) |
| F | mostra/esconde o fantasma |
| G | liga/desliga as sombras (computador mais lento) |
| Esc | menu de pausa (continuar, reiniciar, voltar para a sala, câmera, fantasma, som, sair) |

**Controle** (Xbox, PlayStation ou genérico, ligado por USB/Bluetooth) funciona no jogo inteiro: na tela de abertura, no login, no lobby, nas páginas (perfil, temporada, recordes, Copa) e na corrida.
- **Pilotando:** RT acelera, LT freia e dá ré, analógico esquerdo esterça, A = freio de mão, Y = volta para a pista, B = câmera, X = fantasma, Start = pausa.
- **Nos menus:** direcional ou analógico navega, A confirma, B volta, Start larga. No lobby, LB/RB trocam de carro, Y abre os avisos e X liga a música.
- As dicas de botão na tela mudam sozinhas para teclado ou controle, conforme o que você usou por último.

**Pausa:** no treino, o jogo para de verdade e o cronômetro não conta o tempo parado. Uma corrida online não pode parar para os outros, então o seu carro freia sozinho enquanto o menu está aberto. "Voltar para a sala" (só o anfitrião) cancela a corrida e leva todos de volta ao grid. Sair de uma corrida online pede confirmação.

### Trilha sonora
Coloque arquivos de música (mp3, ogg, m4a, opus, wav ou flac) em:
- `content/music/race/`: tocam na corrida, em ordem aleatória. N pula para a próxima faixa, e a pausa tem "Música" e "Próxima música".
- `content/music/menu/`: tocam no lobby. Se a pasta estiver vazia, toca a música sintetizada do jogo.

O nome do arquivo vira o título na tela: `03 - Bad to the Bone.mp3` aparece como "Bad to the Bone". A trilha abaixa sozinha nos menus e na pausa, e o som do motor continua por cima.

Esses arquivos **não vão para o git**, porque o repositório é público. Copie-os direto para a mesma pasta no servidor. Só jogadores logados conseguem baixá-los. Detalhes em `content/music/LEIA-ME.txt`.

### Celular e tablet
- **Tela cheia na horizontal:** qualquer toque na tela coloca o jogo em tela cheia e trava na horizontal (Android/Chrome). O iPhone não permite isso a sites: aparece o aviso para girar o aparelho. "Adicionar à Tela de Início" abre o jogo sem barras, pelo `static/manifest.webmanifest`.
- **Controles na corrida** (`static/js/ui/touch.js`):
  - à esquerda, arraste o dedo para os lados para virar, com direção analógica;
  - à direita, acelerador, freio e freio de mão, todos multitoque;
  - no topo, câmera, voltar à pista (↺) e pausa (❚❚).
  - Os controles somem quando abre um menu, a pausa ou o replay.
- **Interface:** em telas baixas (celular deitado) a interface encolhe para caber. O painel da sala rola com o botão Largar sempre à vista, e as legendas de teclado somem. No HUD, o velocímetro vai para o centro de baixo e o minimapa para o canto de cima.
- **Gráficos no celular:** resolução máxima de 1,25×, sem antisserrilhado em telas de alta densidade, sombra 1024 e metade das gotas de chuva.

### Desempenho
O visual é o mesmo; o que mudou é o quanto se manda para a placa de vídeo:
- **Objetos repetidos:** árvores, contêineres e carros do pátio eram um bloco único. A sombra redesenhava as mais de 7 mil árvores do mapa a cada quadro. Agora ficam em pedaços de 240 m, e o que está fora da câmera ou da área da sombra não é desenhado (`static/js/perf.js`).
- **Árvores ao longe:** a partir de 150 m a copa usa uma versão com menos faces, os troncos somem a 230 m, e nada além da névoa é desenhado. Na pista do Armazém, os triângulos por quadro caíram de 842 mil para cerca de 360 mil.
- **Carro 3D:** as peças que usam o mesmo material viram uma só malha. O BYD passou de 78 para 21 chamadas de desenho por carro.
- **Céu:** as nuvens leem uma textura de ruído pronta em vez de calcular 5 camadas por pixel.
- **Sombra:** filtro PCF com desfoque no lugar do PCF "soft", quase igual e mais barato.
- **Diagnóstico:** `?perf=1` na URL da corrida expõe `window.racersPerf`.

### Horário e clima
Na sala, o anfitrião escolhe:
- **Horário:** hora real de Brasília, amanhecer, dia, entardecer ou noite.
- **Clima:** variável, sol, nublado, chuva ou tempestade.
- **"O tempo passa na corrida":** uma hora de jogo por minuto real, então uma prova que larga no fim da tarde termina com o sol se pondo.

Todos os pilotos da sala veem o mesmo céu: o estado sai das opções da sala, de uma semente sorteada e do tempo de prova.

- **Céu:** sol e lua andam de leste a oeste, e as cores mudam com a altura do sol. O amanhecer é rosado e o pôr do sol é laranja. À noite há estrelas, lua e nuvens cinza-azuladas. No amanhecer entra uma neblina leve.
- **Clima variável:** muda a cada 2,5 minutos, com transição suave: 50% sol, 25% nublado, 18% chuva e 7% tempestade.
- **Chuva:**
  - gotas que se inclinam com a velocidade e respingos no chão;
  - spray das rodas atrás dos carros;
  - asfalto escuro com poças que refletem o céu, o sol e as luzes;
  - visibilidade menor e som de chuva.
  - A pista leva uns 25 s para encharcar e uns 2 minutos para secar.
- **Pista molhada:** segura 14% menos, na frenagem e nas curvas.
- **Tempestade:** relâmpagos que clareiam o céu e a pista, e trovão que chega depois, mais tarde quanto mais longe o raio caiu.
- **Noite e chuva forte:**
  - os postes ao longo da pista acendem;
  - os carros ligam os faróis, que iluminam o asfalto à frente;
  - as janelas dos prédios acendem.
  - Postes e faróis são luzes calculadas direto no material do cenário, sem custo de luz real. Nos testes, o FPS foi o mesmo de dia e de noite com chuva.
- **HUD:** mostra a hora e o clima (☀ ☁ 🌧 ⛈ ☾).
- **Exceções:** o desafio da semana é sempre de dia e com sol, para ser justo, e a volta guiada também.
- O código está em `static/js/atmos.js` (sol, cores, chuva, postes) e `static/js/look.js` (céu e luzes nos materiais).

### Sons
- **Motor a combustão:** dois loops gravados (`static/audio/engine/`) que mudam de tom conforme o giro. A síntese completa o giro alto e faz os estouros e a troca de marcha. Na pausa, "Motor: gravado/sintético" alterna entre os dois.
- **Chuva e trovão:** chiado da chuva, gotas na lataria, pneu jogando água conforme a velocidade e trovão sintetizado.
- **Elétrico:** o que se ouve é o ronco do pneu e o vento, com um zumbido grave do motor por baixo e o som de alerta para pedestres até 30 km/h. Sem o apito agudo.
- **Menus:** cliques, confirmação, voltar, erro e abrir/fechar painel vêm de `static/audio/ui/`. Se algum arquivo faltar, o som sintetizado entra no lugar.
- Todos os arquivos são CC0 (domínio público). Créditos em `static/audio/LICENCAS.md`.

### Telas
- **Abertura:** cena 3D de dois carros no pátio portuário, com "Pressione Enter/A". O login lembra o último e-mail, avisa quando o Caps Lock está ligado, tem botão para mostrar a senha e mostra os erros dentro do painel.
- **Lobby:**
  - um botão principal "Continuar" que escolhe o próximo passo (sala aberta, missão do dia, desafio ou a última pista);
  - menu em blocos e o carro num showroom com piso espelhado;
  - quem está online, as atividades recentes, o sino de avisos e o anel de nível;
  - os blocos de jogar mostram o desenho da pista e quantos colegas estão online agora;
  - música de fundo opcional, com ambiente de porto (ondas, gaivotas e apito de navio ao longe).
- **Primeira vez:** o piloto escolhe número e cor e vai para uma **volta guiada**. Ela tem dicas na hora certa (largada, acelerar e esterçar, frear quando aparece FREIE, voltar à pista, freio de mão) e o indicador de frenagem ligado.
- **Pós-corrida:** sua posição, quem você ultrapassou no ranking, o XP somando item a item, a barra de nível enchendo e as recompensas reveladas. Qualquer botão acelera a animação. Se você ganhou uma pintura ou placa, o carro aparece com ela numa vitrine girando (é só uma prévia: para usar, equipe no Perfil). No fim há três botões:
  - **Revanche:** larga de novo.
  - **Próxima missão:** abre direto o treino da missão que falta.
  - **Grid:** volta para o grid.
- **Telas grandes:** em 2K e 4K a interface aumenta junto, e o 3D continua em tela cheia.

A física é "arcade com cara de real": o volante comanda direto o giro do carro (resposta rápida, aderência de ~2 g, sem o carro sair de frente) e o carro escorrega um pouco na curva; o freio de mão faz derrapar. Marchas (câmbio automático de 6), freio de ~1 g, velocidades de carro de rua, peso na carroceria, som e marcas de pneu são realistas. Os números ficam em `static/js/physics.js` (`tuning`).

## Estrutura

```
app.py                 entrada (dev: python app.py / prod: gunicorn)
config.py              configurações (via variáveis de ambiente)
racers/
  auth.py              cadastro/login com e-mail e senha
  content.py           carrega e valida os JSON de content/ (recarrega sozinho ao salvar)
  game.py              salas, largada, posições, voltas, resultados (Socket.IO)
  routes.py            páginas: lobby, garagem, corrida, ranking, torneios, /status
  db.py                SQLite: users, lap_times, race_results
static/js/
  track.js             gera a pista 3D a partir dos pontos
  car.js               gera o carro 3D a partir do tipo de carroceria
  physics.js           física arcade (atributos do carro -> dirigibilidade)
  main.js              laço do jogo, câmera, rede, voltas
  hud.js / audio.js    painel e som do motor
content/
  cars/*.json          um arquivo por carro
  tracks/*.json        um arquivo por pista (fotos em tracks/img/)
  tournaments/*.json   um arquivo por torneio
```

Depois de editar o conteúdo, abra **/status** para ver se algum arquivo tem erro. Arquivos com erro são ignorados e não derrubam o jogo.

## Adicionar um carro

`content/cars/civic_do_joao.json` (o nome do arquivo vira o id):

```json
{
  "brand": "Honda",
  "model": "Civic",
  "year": 2012,
  "owner": "João",
  "nickname": "Ventania",
  "story": "Comprado em 2015, já foi 3 vezes pra praia com a família...",
  "body": "sedan",
  "color": "#1e3799",
  "accent": "#222222",
  "stats": { "speed": 7, "acceleration": 7, "handling": 7, "grip": 7 }
}
```

- `body`: `hatch`, `sedan`, `coupe`, `suv`, `pickup` ou `van`
- `stats`: de 1 a 10 cada, **soma máxima 28**, para nenhum carro ser melhor em tudo
- `engine` (opcional): `{ "type": "gasoline", "cylinders": 4 }`. `type` pode ser `gasoline`, `diesel` ou `electric`; `cylinders` muda o ronco (3 cilindros tem o som "manco" característico). O elétrico tem som próprio (assobio do motor, inversor e alerta de pedestre em baixa), marcha única ("D" no painel), torque cheio desde a saída e regeneração ao aliviar.

### Deixar o carro mais parecido com o real

Sem arquivo 3D, o carro é gerado por código. Ele fica bem mais fiel com as **medidas reais** (estão na ficha técnica do fabricante) e alguns **detalhes**:

```json
"dimensions": { "length": 3.78, "width": 1.715, "height": 1.58, "wheelbase": 2.5, "wheel_radius": 0.30 },
"details": { "rims": "aero", "rear_light_bar": true, "roof_spoiler": true, "floating_roof": true, "roof_color": "#111111" }
```

- `wheel_radius` = (aro × 25,4 + 2 × largura do pneu × perfil) / 2000. Ex.: 175/55 R16 dá 0,30.
- `rims`: `aero` ou `spoke`. `floating_roof`: colunas pretas (teto "flutuante").

**Modelo 3D real (.glb):** coloque o arquivo em `content/cars/models/` e acrescente no JSON:

```json
"model_3d": { "file": "meu_carro.glb", "brake_material": "NomeDoMaterialDaLanterna", "paint_material": "NomeDoMaterialDaPintura", "recolor": false, "rotate_y": 0 },
"credit": "Modelo X por Fulano (link), licença CC-BY 4.0"
```

- O jogo ajusta sozinho a escala (pelo `dimensions.length`) e a posição no chão.
- Se o carro aparecer andando de ré, use `"rotate_y": 180`.
- `recolor: true` pinta o material da pintura com a `color` do JSON. Assim um mesmo modelo serve para dois colegas com o mesmo carro em cores diferentes.
- Se o arquivo faltar ou não carregar, o carro gerado por código é usado. Nada quebra.
- Licença **CC-BY** exige crédito: preencha `credit` (ele aparece na Garagem).

**Otimize antes de usar** (meta: até ~3 MB e ~50 mil triângulos por carro):

A ferramenta do projeto só precisa de numpy (e do Pillow, se o modelo tiver textura):

```bash
python tools/glb_slim.py original.glb content/cars/models/meu_carro.glb --length 4.2
```

- `--length`: comprimento real do carro em metros. Use sempre: muitos modelos vêm em centímetros, milímetros ou numa escala qualquer.
- `--cell` (padrão 0.012), `--wheel` e `--interior`: tamanho dos detalhes que somem, em metros, na carroceria, nas rodas e no interior. Valores maiores deixam o modelo mais leve. Os carros atuais usam `--cell 0.02 --wheel 0.03 --interior 0.08`.
- `--coarse Noir,black`: trata esses materiais como interior. Ajuda quando peças escuras e cheias de detalhe (motor, chassi) pesam muito.
- `--drop-nodes 27`: remove nós que vieram junto com o modelo (chão, caixa, cenário).
- `--tex 1024`: tamanho máximo das texturas.

**Depois, compacte** (último passo, sem mudar o visual):

```bash
python tools/glb_pack.py content/cars/models/meu_carro.glb            # --tex 512 se tiver muitas texturas
```

- A geometria passa a usar inteiros: posição em 16 bits, normal em 8 e coordenada de textura em 16. O arquivo fica de 30% a 60% menor. O jogo converte de volta ao carregar.
- O servidor manda os modelos comprimidos com gzip. O BYD, por exemplo, baixa 915 KB em vez de 1,9 MB.
- Na corrida, o seu carro começa a baixar junto com a página. A tela de carregamento só some quando o modelo completo está pronto e os shaders estão compilados, no máximo 8 s. Assim o carro já aparece completo, sem a versão simplificada.

Modelos com animação ou compressão Draco: use o gltf-transform:

```bash
npx @gltf-transform/cli optimize original.glb content/cars/models/meu_carro.glb   --compress quantize --texture-compress webp --texture-size 1024   --simplify true --simplify-ratio 0.15 --simplify-error 0.002
```

## Adicionar uma pista

`content/tracks/unidade_centro.json`. O traçado pode ser dado de dois jeitos:

**Coordenadas do Google Maps** (clique com o botão direito no mapa para copiar lat/lng), em ordem, contornando o circuito:

```json
{
  "name": "Circuito do Centro",
  "unit": "Unidade Centro",
  "photo": "unidade_centro.jpg",
  "width": 16,
  "laps": 3,
  "scale": 1.0,
  "geo_points": [[-23.5501, -46.6331], [-23.5495, -46.6310], "..."],
  "unit_building": { "at": 0.03, "side": "left", "offset": 30 }
}
```

**Ou pontos em metros** (`"points": [[x, z], ...]`), como em `pista_exemplo.json`.

- Mínimo de 4 pontos. A spline fecha o circuito sozinha. Uns 12 a 25 pontos dão uma boa pista.
- `scale`: aumenta ou diminui o traçado (ex.: 1.5 para uma pista 50% maior)
- `photo`: arquivo em `content/tracks/img/`. Vira a fachada do prédio da unidade ao lado da pista
- `unit_building.at`: posição do prédio ao longo da volta (0 a 1); `side`: `left` ou `right`
- Opcionais: `theme` (cores do chão, céu e asfalto), `scenery` (quantidade de árvores e prédios), `min_lap_ms`

### Mapa real da unidade (OpenStreetMap)

Com `"map": true` no JSON da pista, o cenário ao redor vem do mapa real: mar e linha da costa, prédios com formato e altura, ruas, píeres, áreas verdes e árvores. Para gerar ou atualizar:

```bash
python tools/osm_import.py <id_da_pista>            # baixa do OpenStreetMap (raio de 800 m)
python tools/osm_import.py <id_da_pista> --radius 1200
```

O resultado fica em `content/tracks/maps/<id>.json`. Terminais em ilha (como o Porto-Ilha da Intersal) também funcionam: a ilha vira terra e todo o entorno vira mar. O traçado (`geo_points`) deve seguir as vias reais da unidade. O crédito "© colaboradores do OpenStreetMap" aparece na tela, como a licença ODbL exige.

Opcionais para unidades portuárias, no bloco `"port"`: `"yard"` (polígono do pátio onde ficam contêineres e carros), `"quay"` (linha do cais, para o navio e os guindastes) e `"water": false` (o mar vem do mapa real).

`"runoff"`: largura da área de escape até a barreira, em metros (padrão 9).

**Terminal em alto-mar** (`"offshore": true` no bloco `"port"`, usado no Porto-Ilha): o mar fica `"sea_level"` metros abaixo do piso (padrão -4,5) e o cenário passa a ter:
- a ilha como laje de aço sobre estacas, com defensas, cabeços e faixa de segurança na borda;
- a pista e a ponte sobre tabuleiros com estacas e contraventamento;
- a plataforma do carregador de navios, os dolfins de atracação ligados por passarelas e as amarras do navio;
- guindastes de caçamba descarregando barcaças de sal, rebocadores e um comboio vindo da costa;
- prédio de operação, oficina, caixa d'água, torres de iluminação e luzes de navegação piscando;
- graneleiros fundeados ao longe (posições em `"anchored"`: `[[x, z, rumo], ...]`).

Tudo fica em `static/js/offshore.js`.

### Cobertura do solo (asfalto, terra, grama, mata, água)

O chão e a mata em volta da pista vêm de uma classificação feita a partir de imagem de satélite:

```bash
pip install pillow numpy          # só na máquina de quem gera o mapa
python tools/landcover.py <id_da_pista>             # margem de 350 m em volta da pista
python tools/landcover.py <id_da_pista> --pad 500
```

Gera `content/tracks/maps/<id>.landcover.png` (uma cor por classe) e `<id>.landcover.json`. Só a classificação vai para o jogo, não a foto. Se algo saiu errado (por exemplo, uma sombra virou "mata"), abra o PNG em qualquer editor e pinte com as cores da tabela `CLASSES` em `tools/landcover.py`. As imagens vêm do Esri World Imagery: confira os termos de uso do provedor antes de usar fora da empresa.

### Prédios que o OpenStreetMap não tem

Muitas unidades não têm os galpões mapeados no OSM. Dá para desenhar à mão no JSON da pista, com cantos em `[lat, lng]` (pegue no Google Maps com clique direito):

```json
"extra_buildings": [
  {"name": "Armazém leste", "h": 9, "color": "#c4c7ca", "roof": "gable",
   "p": [[-12.71414, -38.47808], [-12.71414, -38.47770], [-12.71321, -38.47770], [-12.71321, -38.47808]]}
]
```

`h` é a altura das paredes em metros. `roof` pode ser `flat` (plano), `gable` (duas águas, ao longo do lado maior) ou `arch` (arco, para tendas e galpões curvos). Um prédio desenhado à mão substitui o do OSM no mesmo lugar.

Para conferir a pista inteira de cima, abra a corrida com `&cam=top` no fim do endereço.

### Bairros inteiros: prédios detectados por satélite

Fora do centro das cidades, o OSM costuma ter poucos prédios: o entorno do Armazém tinha 35, o do Pátio 1 e o do Píer 63, contra 751 no Cais. Para preencher, `tools/msb_import.py` acrescenta os contornos do **Microsoft Global ML Building Footprints**, prédios detectados por IA em imagens de satélite (licença ODbL):

```bash
# 1) na lista https://minedbuildings.z5.web.core.windows.net/global-buildings/dataset-links.csv
#    pegue o arquivo de Location=Brazil cujo quadkey cobre a pista (Salvador e região: 211021021)
# 2) rode depois do osm_import.py
python tools/osm_import.py <id_da_pista> --radius 1300
python tools/msb_import.py <id_da_pista> --src regiao.csv.gz --radius 1300
python tools/landcover.py <id_da_pista> --pad 1000      # chão e mata até onde vão os prédios
```

- Os prédios do OSM e os `extra_buildings` da pista têm prioridade: os detectados que se sobrepõem a eles são descartados.
- A altura vem do arquivo quando existe. Senão, é estimada pelo tamanho da planta: casa térrea, sobrado, prédio baixo ou galpão.
- Rodar de novo não duplica nada.
- O crédito da Microsoft aparece na tela junto com o do OSM.

### Visual e voo de drone

Na primeira largada de cada sala, um voo de drone de 8 s mostra a pista: começa no alto, girando em volta do circuito, desce pelo trecho final e pousa atrás do seu carro, já com o semáforo. O tempo fica em `INTRO_SECONDS` (`racers/game.py`). Na revanche, a largada é direta.

O acabamento visual (céu com nuvens, janelas e chapas nos prédios, grão no chão e no asfalto, água com reflexo) é todo procedural e fica em `static/js/look.js`.

**Desempenho.** A resolução se ajusta sozinha: começa nítida (até 1,5× em telas retina) e, se o jogo cair abaixo de ~45 fps, baixa aos poucos até 0,75×; quando sobra folga por alguns segundos, volta a subir. O cenário, a iluminação e os efeitos não mudam, só a nitidez. O laço principal evita alocar memória e mexer no HTML a cada quadro (o HUD só é reescrito quando um número muda, e o traçado do minimapa é desenhado uma vez), para não haver engasgos de coleta de lixo.

## Competição e progressão

**Contra o relógio**
- *Fantasma*: a melhor volta de cada piloto em cada pista fica gravada (posição a cada 50 ms, tabela `ghosts`). Na tela da sala você escolhe correr contra o seu, contra o mais rápido da pista ou contra o de um colega.
- *Parciais*: a volta é dividida em 4 setores pelos 3 pontos de controle. Roxo é o melhor setor da pista, verde o seu melhor e amarelo um setor mais lento. A *volta ideal* é a soma dos seus melhores setores.
- *Delta ao vivo*: +0,42 ou −0,18 contra o fantasma (ou contra a sua melhor volta).
- *Medalhas* de bronze, prata e ouro por pista. Os tempos-alvo saem do comprimento da pista (16, 19,5 e 23 m/s de média) ou de `"medals": {"gold": 35000, "silver": 41000, "bronze": 50000}` no JSON da pista.

**Volta inválida**: as quatro rodas fora da pista por mais de 1 s, ou usar o R para voltar, invalida a volta, que não vale recorde. A *volta limpa* é a que não encosta no muro.

**Desafio da semana**: pista e carro iguais para todos, sorteados de forma fixa pela semana. O ranking vale de segunda a domingo. Fica em `racers/progress.py` (`weekly_challenge`).

**Avisos**: quem passa o seu tempo ou toma o seu recorde gera um aviso, mostrado no menu na próxima vez que você entra.

**Corrida online**
- Vácuo: colado atrás de outro carro, o arrasto cai até 45%.
- Batidas pelo peso, estimado pelo tamanho do carro: o Scania empurra o Smart.
- Largada: acelerar bem no verde dá impulso, e quem segura o acelerador antes do verde patina.
- O anfitrião pode ligar a *ajuda para quem está atrás*. Com ela, as voltas não valem recorde, nem para a Copa, nem para o desafio.

**Perfil** (`/profile`): km rodados, vitórias, pódios, recordes, voltas limpas, melhor drift, carro favorito e medalhas por pista. As conquistas liberam títulos (“Rei do Pátio”, “Mestre do Drift”, “Muro Nunca”…) e pinturas. Pintura, número no teto e título aparecem para todos na corrida. São só visuais e valem para qualquer carro.

**Replay**: no fim da corrida, assista à corrida inteira ou à sua melhor volta, com câmeras de drone, de TV na beira da pista e de helicóptero. C troca a câmera e Esc sai.

Para testes, `?bot=1` na URL da corrida liga um piloto automático simples.

### Passe da temporada

Grátis para todos e **só visual** (nada muda o desempenho do carro). Fica em `racers/season.py`; a página é `/season` (menu **Temporada**).

- **Temporadas de 8 semanas**, a partir de 30/11/2026 (`BASE`, `WEEKS`). Cada uma tem uma *pista da temporada*, que dá 50% a mais de XP por volta.
- **40 níveis de 600 XP.** XP por volta válida (+20, +10 se limpa), recorde pessoal (+40, mais 20/40/60 pela medalha), recorde da pista (+100), terminar treino (+30) e corrida online (+60; 1º +120, 2º +80, 3º +50). Volta inválida não conta, e depois de 80 voltas no dia cada volta vale 5 XP.
- **Missões:** 3 do dia (+150 XP cada) e 5 da semana (+400), sorteadas por piloto entre voltas, voltas limpas, pista ou carro específico, drift, vácuo, largada perfeita, medalhas, recordes pessoais, pódios e desafio da semana.
- **Recompensas** (tabela `SCHEDULE`): pinturas com cores de cada temporada, cor do nome que aparece sobre o carro, placas do número (a dourada no nível 28) e títulos. O que foi ganho fica para sempre e se equipa no **Perfil**.
- **Ranking:** no fim da temporada, os 3 com mais XP ganham os títulos de Campeão, Vice e 3º da temporada.
- Na corrida aparecem "+XP", as missões concluídas e o nível novo; ao subir de nível, chega também um aviso no lobby.

## Segurança e anticheat

A física roda no navegador, para o carro responder na hora. Por isso o servidor não confia no que o navegador diz e confere se cada volta é **fisicamente possível**, com folga para lag. Quem joga limpo não percebe nada.

- **Toda volta vai com a trajetória.** O servidor (`racers/anticheat.py`) refaz a linha da pista e confere:
  - se o carro passou pela volta inteira, sem atalho;
  - se não saiu da pista: só conta com o carro inteiro além da zebra. Uma escapada curta numa curva não invalida; o navegador invalida 1,5 s seguidos fora ou 4 s somados na volta, e o servidor tolera 2,5 s seguidos ou 6 s somados;
  - se não teve teletransporte;
  - se a velocidade não passou da máxima do carro;
  - se as curvas não passaram do possível para aquele carro.
  - Volta reprovada não vale recorde nem XP, e o motivo aparece na tela.
- **Recorde da pista mais de 5% melhor** que o anterior vai para **análise**. A volta conta XP normalmente, mas o tempo só entra nos recordes depois que um admin aprova em `/admin/reviews`. O piloto recebe um aviso quando o tempo é aprovado ou recusado. Os admins são os e-mails de `RACERS_ADMIN_EMAILS`.
- **Corrida online:** a posição na corrida não passa do que o carro percorreria na velocidade máxima desde a largada, e só termina a prova quem percorreu as voltas.
- **Drift:** a pontuação aceita é limitada ao que a física permite no tempo decorrido.
- **Login:** depois de 6 senhas erradas, o mesmo e-mail e IP ficam bloqueados por 10 minutos.
- **Chave da sessão:** sem `RACERS_SECRET_KEY`, o jogo gera uma chave aleatória em `instance/secret_key` (fora do git). Valores de exemplo do repositório não são aceitos como chave.

## Torneios

`content/tournaments/copa_2027.json`. Formato contra-relógio: em cada etapa vale a melhor volta do piloto dentro do período. Os pontos seguem a tabela `points`.

```json
{
  "name": "Copa 2027",
  "description": "Uma etapa por unidade",
  "points": [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
  "stages": [
    { "track": "unidade_centro", "start": "2027-01-05", "end": "2027-01-16" }
  ]
}
```

## Deploy no servidor Oracle (Linux)

```bash
sudo useradd -r -m -d /opt/racers racers
sudo cp -r . /opt/racers && sudo chown -R racers: /opt/racers
cd /opt/racers
sudo -u racers python3 -m venv venv
sudo -u racers venv/bin/pip install -r requirements.txt
sudo -u racers cp deploy/env.example .env     # edite a SECRET_KEY e o domínio de e-mail
sudo cp deploy/racers.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now racers
sudo dnf install -y nginx                      # (ou apt)
sudo cp deploy/nginx-racers.conf /etc/nginx/conf.d/racers.conf
sudo systemctl enable --now nginx
# Oracle Linux: libera a porta 80 no firewall local
sudo firewall-cmd --permanent --add-service=http && sudo firewall-cmd --reload
# SELinux: permite o nginx fazer proxy para o gunicorn
sudo setsebool -P httpd_can_network_connect 1
```

Na **Oracle Cloud (OCI)**, libere também a porta 80 (ou 443) na *Security List* / *NSG* da VCN, de preferência só para a faixa de IP da empresa.

> **Importante:** use sempre `-w 1` (um worker). As salas ficam na memória do processo; as threads (`--threads 50`) dão conta de 12 jogadores com folga.

Backup: basta copiar `instance/racers.db` e a pasta `content/`.
