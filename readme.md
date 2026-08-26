# Bot de Triagem e Remarketing para Assistência Técnica (WhatsApp)

Este projeto é um sistema autônomo desenvolvido em Node.js para automatizar o atendimento inicial de uma assistência técnica via WhatsApp e recuperar leads (clientes) que abandonaram o funil de atendimento.

## O Problema que este projeto resolve
1. **Triagem de Leads:** Filtra automaticamente o tipo de equipamento (Macbook/Notebook/iPhone) e o defeito antes de passar para um atendente humano.
2. **Atendimento Fora de Horário:** Informa automaticamente o horário de funcionamento caso o cliente chame de madrugada/finais de semana.
3. **Remarketing Automático:** Um worker roda em background e identifica clientes que pararam de responder há mais de 4 horas, disparando uma mensagem amigável para retomar o atendimento.

##Arquitetura e Padrões
- **Máquina de Estados (State Machine):** Utilizada no banco de dados para rastrear a etapa exata de cada cliente no funil de atendimento.
- **Micro-Workers:** O sistema foi dividido em dois processos isolados (Triagem instantânea vs. Varredura agendada) para evitar gargalos de processamento.

##🛠ecnologias Utilizadas
- **Node.js** (Ambiente de execução)
- **@whiskeysockets/baileys** (Conexão via WebSocket com a API do WhatsApp)
- **SQLite3** (Banco de dados leve e rápido para persistência de estado)
- **Node-Cron** (Agendador de tarefas para o remarketing)
- **PM2** (Gerenciador de processos em background)
- **AWS EC2** (Infraestrutura de hospedagem na nuvem)

## Como rodar o projeto

1. Clone o repositório: `git clone https://github.com/dedaloaraujo/Bot-de-Triagem-e-Remarketing-para-Assistencia-Tecnica`
2. Instale as dependências: `npm install`
3. Rode o bot principal para gerar o QR Code: `node index.js`
4. Após conectar, inicie os processos em background com PM2:
   - `pm2 start index.js --name "bot-triagem"`
   - `pm2 start remarketing.js --name "bot-remarketing"`
