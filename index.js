const { makeWASocket, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const { iniciarBanco } = require('./database.js');
const qrcode = require('qrcode-terminal');

function isHorarioComercial() {
    const agora = new Date();
    const hora = parseInt(agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', hour12: false }));
    const diaSemanaStr = agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', weekday: 'long' }).toLowerCase();
    const diasUteis = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira'];
    return diasUteis.includes(diaSemanaStr) && (hora >= 9 && hora < 17);
}

function getSaudacao() {
    const agora = new Date();
    // Puxa a hora exata no fuso correto
    const hora = parseInt(agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', hour12: false }));
    
    if (hora >= 5 && hora < 12) return "Bom dia";
    if (hora >= 12 && hora < 18) return "Boa tarde";
    return "Boa noite";
}

async function iniciarBot() {
    const db = await iniciarBanco();
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    
    const sock = makeWASocket({ auth: state, printQRInTerminal: false });
    sock.ev.on('creds.update', saveCreds);

    // Mostra o QR Code no terminal quando precisar logar
    sock.ev.on('connection.update', (update) => {
        const { connection, qr } = update;
        if (qr) qrcode.generate(qr, { small: true });
        if (connection === 'open') console.log('✅ Bot conectado e pronto para uso!');
    });

    sock.ev.on('messages.upsert', async (m) => {
        const msg = m.messages[0];
        if (!msg.message || msg.key.fromMe || msg.key.remoteJid === 'status@broadcast') return;

        const remetente = msg.key.remoteJid;
        const textoRecebido = (msg.message.conversation || msg.message.extendedTextMessage?.text || "").trim();
        
        console.log(`[TESTE] O número ${remetente} disse: "${textoRecebido}"`);
        
        // Puxa o cliente no banco de dados ANTES de olhar o relógio
        let lead = await db.get(`SELECT * FROM leads WHERE telefone = ?`, [remetente]);

        // --- 1. REGRA DE HORÁRIO COMERCIAL ---
        if (!isHorarioComercial()) {
            
            // Se for um cliente novo, ou se ele ainda NÃO recebeu o aviso de fora de horário hoje
            if (!lead || lead.etapa !== 'FORA_HORARIO') {
                const saudacao = getSaudacao(); 

                await sock.sendMessage(remetente, { 
                    text: `${saudacao}!\n\nNossa assistência técnica atende de segunda a sexta, das 09h às 17h. 🛠️\n\nDeixe os detalhes do seu aparelho e defeito aqui.\nAssim que abrirmos, um técnico entrará em contato!` 
                });
                
                // Grava no banco que ele agora está na etapa FORA_HORARIO
                if (!lead) {
                    await db.run(`INSERT INTO leads (telefone, etapa, origem, ultima_interacao) VALUES (?, 'FORA_HORARIO', 'ORGANICO', CURRENT_TIMESTAMP)`, [remetente]);
                } else {
                    await db.run(`UPDATE leads SET etapa = 'FORA_HORARIO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
                }
            } else {
                // Se ele JÁ recebeu o aviso e continuou digitando para explicar o defeito...
                // O bot fica em silêncio e apenas atualiza o "visto por último" dele no banco
                await db.run(`UPDATE leads SET ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
            }
            
            return; // Encerra a leitura da mensagem aqui para ele não ir para a triagem.
        }

        // --- 2. NOVA MENSAGEM: CHECANDO SE VEIO DE ANÚNCIO OU SE É ORGÂNICO ---
if (!lead || lead.etapa === 'FORA_HORARIO' || textoRecebido.includes('💻')) {
            // Se já existia, apaga para recomeçar o fluxo limpo
            if (lead) await db.run(`DELETE FROM leads WHERE telefone = ?`, [remetente]);

            let equipamento = 'Notebook'; // Como os anúncios ativos são de notebook
            let defeito = null;
            let origem = 'ORGANICO';
            let etapa = 'AGUARDANDO_EQUIPAMENTO';

            // SEUS GATILHOS DE ANÚNCIO (Os Emojis)
            if (textoRecebido.includes('🛠️💻')) { defeito = 'Troca de tela'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('⌨️💻')) { defeito = 'Troca de teclado'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('🔋💻')) { defeito = 'Troca de bateria'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('🩹💻')) { defeito = 'Reparo de carcaça / dobradiças'; origem = 'ANUNCIO'; }

           // SE ELE VEIO DO ANÚNCIO (Achou os emojis)
            if (origem === 'ANUNCIO') {
                etapa = 'AGUARDANDO_MODELO'; 
                await db.run(
                    `INSERT INTO leads (telefone, etapa, tipo_equipamento, tipo_defeito, origem, ultima_interacao) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`, 
                    [remetente, etapa, equipamento, defeito, origem]
                );
                
                // Gera o "Bom dia", "Boa tarde" ou "Boa noite" dinamicamente
                const saudacao = getSaudacao(); 

                // Mensagem direta, pulando a triagem de equipamento/defeito
                await sock.sendMessage(remetente, { 
                    text: `${saudacao}!\n\nVi que você precisa de orçamento para ${defeito} para o seu ${equipamento}.\n\nPara eu te passar o valor, me diga Qual é o modelo exato do seu ${equipamento}?` 
                });
                return; 
            }
            else {
                // SE ELE MANDOU UM "OI" NORMAL (Orgânico)
                
                // 1. Puxamos a saudação aqui também!
                const saudacao = getSaudacao(); 

                await db.run(`INSERT INTO leads (telefone, etapa, origem, ultima_interacao) VALUES (?, 'AGUARDANDO_EQUIPAMENTO', 'ORGANICO', CURRENT_TIMESTAMP)`, [remetente]);
                
                // 2. Colocamos a variável na mensagem
                await sock.sendMessage(remetente, { 
                    text: `${saudacao}!\n\nBem-vindo à nossa Assistência Técnica! 💻\nPara agilizar seu orçamento, me diga qual é o seu equipamento:\n\n[1] Macbook\n[2] Notebook Padrão\n[3] iPhone` 
                });
                return; 
            }
        }

        // --- 3. FLUXO PARA QUEM MANDOU UM "OI" NORMAL E CONTINUOU A CONVERSA ---
        if (lead.etapa === 'AGUARDANDO_EQUIPAMENTO') {
            const equipamento = textoRecebido.includes('1') ? 'Macbook' : textoRecebido.includes('2') ? 'Notebook' : textoRecebido.includes('3') ? 'iPhone' : null;
            if (!equipamento) return sock.sendMessage(remetente, { text: "Por favor, responda com [1] para Macbook, [2] para Notebook ou [3] para iPhone." });

            await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_DEFEITO', tipo_equipamento = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [equipamento, remetente]);
            
            let menuDefeitos = "";
            if (equipamento === 'Notebook') menuDefeitos = "[1] Troca de Tela\n[2] Troca de Bateria\n[3] Troca de Teclado\n[4] Reparo de Carcaça";
            if (equipamento === 'Macbook') menuDefeitos = "[1] Troca de Tela\n[2] Troca de Bateria\n[3] Troca de Teclado";
            if (equipamento === 'iPhone') menuDefeitos = "[1] Troca de Tela\n[2] Troca de Bateria\n[3] Troca de Vidro Traseiro";

            await sock.sendMessage(remetente, { text: `Certo, um ${equipamento}! Qual o serviço que você precisa?\n\n${menuDefeitos}` });
        }
        else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
            let defeito = "Outro";
            if (textoRecebido.includes('1')) defeito = "Troca de Tela";
            if (textoRecebido.includes('2')) defeito = "Troca de Bateria";
            if (textoRecebido.includes('3')) defeito = (lead.tipo_equipamento === 'iPhone') ? "Vidro Traseiro" : "Troca de Teclado";
            if (textoRecebido.includes('4') && lead.tipo_equipamento === 'Notebook') defeito = "Reparo de Carcaça";

            await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_MODELO', tipo_defeito = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [defeito, remetente]);
            await sock.sendMessage(remetente, { text: `Perfeito! Para finalizar, qual é o modelo exato e o ano do seu ${lead.tipo_equipamento}?` });
        }
        else if (lead.etapa === 'AGUARDANDO_MODELO') {
            const modelo = textoRecebido;
            await db.run(`UPDATE leads SET etapa = 'ATENDIMENTO_HUMANO', modelo_aparelho = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [modelo, remetente]);
            await sock.sendMessage(remetente, { text: `Obrigado! Já anotei aqui: ${lead.tipo_equipamento} - ${lead.tipo_defeito} (${modelo}).\n\nUm técnico já vai assumir seu atendimento para passar o orçamento.` });
        }
        else if (lead.etapa === 'ATENDIMENTO_HUMANO') {
            await db.run(`UPDATE leads SET ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
        }
    });
}

iniciarBot();
