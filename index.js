const { makeWASocket, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const { iniciarBanco } = require('./database.js');

// Função de Horário Comercial (Seg-Sex, 09h às 17h)
function isHorarioComercial() {
    const agora = new Date();
    const hora = parseInt(agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', hour12: false }));
    const diaSemanaStr = agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', weekday: 'long' }).toLowerCase();
    
    const diasUteis = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira'];
    return diasUteis.includes(diaSemanaStr) && (hora >= 9 && hora < 17);
}

async function iniciarBot() {
    const db = await iniciarBanco();
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    
    const sock = makeWASocket({ auth: state, printQRInTerminal: true });
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async (m) => {
        const msg = m.messages[0];
        if (!msg.message || msg.key.fromMe || msg.key.remoteJid === 'status@broadcast') return;

        const remetente = msg.key.remoteJid;
        const textoRecebido = msg.message.conversation || msg.message.extendedTextMessage?.text || "";
        
        // 1. Regra do Fora de Horário
        if (!isHorarioComercial()) {
            await sock.sendMessage(remetente, { 
                text: "Olá! Nossa assistência técnica atende de segunda a sexta, das 09h às 17h. 🛠️\n\nDeixe os detalhes do seu aparelho e defeito aqui. Assim que abrirmos, um técnico assumirá seu atendimento com prioridade!" 
            });
            // Registra o cliente silenciosamente para o remarketing no dia seguinte
            await db.run(`INSERT OR IGNORE INTO leads (telefone, etapa, ultima_interacao) VALUES (?, 'FORA_HORARIO', CURRENT_TIMESTAMP)`, [remetente]);
            return; 
        }

        // 2. MÁQUINA DE ESTADOS (Triagem no Horário Comercial)
        // Busca o cliente no banco
        const lead = await db.get(`SELECT * FROM leads WHERE telefone = ?`, [remetente]);

        if (!lead) {
            // Cliente Novo (Etapa 0)
            await db.run(`INSERT INTO leads (telefone, etapa, ultima_interacao) VALUES (?, 'AGUARDANDO_EQUIPAMENTO', CURRENT_TIMESTAMP)`, [remetente]);
            
            await sock.sendMessage(remetente, { 
                text: "Bem-vindo à nossa Assistência Técnica! 💻\nPara agilizar seu orçamento, me diga qual é o seu equipamento:\n\n[1] Macbook\n[2] Notebook Padrão" 
            });
        } 
        else if (lead.etapa === 'AGUARDANDO_EQUIPAMENTO') {
            // Etapa 1
            const equipamento = textoRecebido.includes('1') ? 'Macbook' : textoRecebido.includes('2') ? 'Notebook' : null;
            
            if (!equipamento) {
                await sock.sendMessage(remetente, { text: "Por favor, responda com [1] para Macbook ou [2] para Notebook." });
                return;
            }

            await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_DEFEITO', tipo_equipamento = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [equipamento, remetente]);
            
            await sock.sendMessage(remetente, { 
                text: `Certo, um ${equipamento}! Qual o serviço que você precisa?\n\n[1] Troca de Tela\n[2] Troca de Teclado\n[3] Troca de Bateria\n[4] Reparo de Carcaça\n[5] Outro` 
            });
        }
        else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
            // Etapa 2
            let defeito = "Outro";
            if (textoRecebido.includes('1')) defeito = "Troca de Tela";
            if (textoRecebido.includes('2')) defeito = "Troca de Teclado";
            if (textoRecebido.includes('3')) defeito = "Troca de Bateria";
            if (textoRecebido.includes('4')) defeito = "Reparo de Carcaça";

            // Finaliza a triagem e joga para o atendimento humano (ou remarketing se ele sumir depois daqui)
            await db.run(`UPDATE leads SET etapa = 'ATENDIMENTO_HUMANO', tipo_defeito = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [defeito, remetente]);
            
            await sock.sendMessage(remetente, { 
                text: `Perfeito! Já registrei aqui que seu ${lead.tipo_equipamento} precisa de ${defeito}.\n\nUm dos nossos técnicos já vai analisar a disponibilidade da peça e te passar o orçamento. Aguarde um instante!` 
            });
        }
        else if (lead.etapa === 'ATENDIMENTO_HUMANO') {
            // Atualiza a hora da última interação para zerar o cronômetro do remarketing
            await db.run(`UPDATE leads SET ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
        }
    });
}

iniciarBot();
