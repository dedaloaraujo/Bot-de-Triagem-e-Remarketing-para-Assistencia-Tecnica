const { makeWASocket, useMultiFileAuthState } = require('@whiskeysockets/baileys');
const { iniciarBanco } = require('./database.js');
const qrcode = require('qrcode-terminal');
const cron = require('node-cron'); // O relógio mágico do remarketing integrado

function isHorarioComercial() {
    const agora = new Date();
    const hora = parseInt(agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', hour12: false }));
    const diaSemanaStr = agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', weekday: 'long' }).toLowerCase();
    const diasUteis = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira'];
    return diasUteis.includes(diaSemanaStr) && (hora >= 9 && hora < 17);
}

function getSaudacao() {
    const agora = new Date();
    const hora = parseInt(agora.toLocaleString('pt-BR', { timeZone: 'America/Maceio', hour: '2-digit', hour12: false }));
    if (hora >= 5 && hora < 12) return "Bom dia";
    if (hora >= 12 && hora < 18) return "Boa tarde";
    return "Boa noite";
}

async function iniciarBot() {
    const db = await iniciarBanco();
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    
    // A CONEXÃO ÚNICA (Usada tanto pela triagem quanto pelo remarketing)
    const sock = makeWASocket({ auth: state, printQRInTerminal: false });
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, qr } = update;
        if (qr) qrcode.generate(qr, { small: true });
        if (connection === 'open') console.log('✅ Super-Bot conectado e pronto para uso!');
    });

    // ==============================================================
    // CÉREBRO 1: ATENDIMENTO EM TEMPO REAL (TRIAGEM)
    // ==============================================================
    sock.ev.on('messages.upsert', async (m) => {
        const msg = m.messages[0];
        
        // 1. Ignora status e grupos
        if (!msg.message || msg.key.remoteJid === 'status@broadcast' || msg.key.remoteJid.endsWith('@g.us')) return;

        const remetente = msg.key.remoteJid;

        // 2. Anti-Tiro no Pé (Se você digitar, ele passa para ATENDIMENTO_HUMANO)
        if (msg.key.fromMe) {
            if (!msg.key.id.startsWith('BAE5')) {
                const leadExistente = await db.get(`SELECT * FROM leads WHERE telefone = ?`, [remetente]);
                
                if (!leadExistente) {
                    await db.run(
                        `INSERT INTO leads (telefone, etapa, origem, ultima_interacao) VALUES (?, 'ATENDIMENTO_HUMANO', 'HUMANO', CURRENT_TIMESTAMP)`,
                        [remetente]
                    );
                } else {
                    await db.run(
                        `UPDATE leads SET etapa = 'ATENDIMENTO_HUMANO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`,
                        [remetente]
                    );
                }
            }
            return; 
        }

        const textoRecebido = (msg.message.conversation || msg.message.extendedTextMessage?.text || "").trim();
        let lead = await db.get(`SELECT * FROM leads WHERE telefone = ?`, [remetente]);

        // 3. Horário Comercial e Correção Noturna
        if (!isHorarioComercial()) {
            if (!lead || (lead.etapa !== 'FORA_HORARIO' && lead.etapa !== 'ATENDIMENTO_HUMANO')) {
                const saudacao = getSaudacao(); 

                await sock.sendMessage(remetente, { text: `${saudacao}!` });
                await new Promise(resolve => setTimeout(resolve, 1500));
                await sock.sendMessage(remetente, { text: `Nossa assistência técnica atende de segunda a sexta, das 09h às 17h.` });
                await new Promise(resolve => setTimeout(resolve, 1500));
                await sock.sendMessage(remetente, { text: `Deixe os detalhes do seu aparelho e defeito aqui.` });
                await new Promise(resolve => setTimeout(resolve, 1500));
                await sock.sendMessage(remetente, { text: `Assim que possível entraremos em contato.` });
                                
                if (!lead) {
                    await db.run(`INSERT INTO leads (telefone, etapa, origem, ultima_interacao) VALUES (?, 'FORA_HORARIO', 'ORGANICO', CURRENT_TIMESTAMP)`, [remetente]);
                } else {
                    await db.run(`UPDATE leads SET etapa = 'FORA_HORARIO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
                }
            } else {
                await db.run(`UPDATE leads SET ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
            }
            return; 
        }

        // 4. Triagem (Anúncio vs Orgânico)
        if (!lead || lead.etapa === 'FORA_HORARIO' || textoRecebido.includes('💻')) {
            if (lead) await db.run(`DELETE FROM leads WHERE telefone = ?`, [remetente]);

            let equipamento = 'Notebook'; 
            let defeito = null;
            let origem = 'ORGANICO';
            let etapa = 'AGUARDANDO_EQUIPAMENTO';

            if (textoRecebido.includes('🛠️💻')) { defeito = 'a troca da tela'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('⌨️💻')) { defeito = 'a troca do teclado'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('🔋💻')) { defeito = 'a troca de bateria'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('🩹💻')) { defeito = 'o reparo de carcaça / dobradiças'; origem = 'ANUNCIO'; }

           if (origem === 'ANUNCIO') {
                // Se for carcaça, pula o modelo e joga pro humano avaliar a foto
                if (defeito === 'o reparo de carcaça / dobradiças') {
                    etapa = 'ATENDIMENTO_HUMANO';
                } else {
                    etapa = 'AGUARDANDO_MODELO'; 
                }

                await db.run(
                    `INSERT INTO leads (telefone, etapa, tipo_equipamento, tipo_defeito, origem, ultima_interacao) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`, 
                    [remetente, etapa, equipamento, defeito, origem]
                );
                
                const saudacao = getSaudacao(); 
                await sock.sendMessage(remetente, { text: `${saudacao}!` });
                await new Promise(resolve => setTimeout(resolve, 1500));
                
                await sock.sendMessage(remetente, { text: `Vi que você precisa fazer ${defeito} do seu ${equipamento}.` });
                await new Promise(resolve => setTimeout(resolve, 1500));

                // A pergunta muda dependendo do defeito
                if (defeito === 'o reparo de carcaça / dobradiças') {
                    await sock.sendMessage(remetente, { text: `Manda uma foto ou vídeo pra gente te passar o valor do reparo.` });
                } else {
                    await sock.sendMessage(remetente, { text: `Para eu te passar o valor, me diga: qual é a marca e o modelo exato do seu ${equipamento}?` });
                }
                
                return; 
            }
            else {
                const saudacao = getSaudacao(); 
                await db.run(`INSERT INTO leads (telefone, etapa, origem, ultima_interacao) VALUES (?, 'AGUARDANDO_CATEGORIA', 'ORGANICO', CURRENT_TIMESTAMP)`, [remetente]);
                
                await sock.sendMessage(remetente, { text: `${saudacao}!` });
                await new Promise(resolve => setTimeout(resolve, 1500));
                await sock.sendMessage(remetente, { text: `Bem-vindo à nossa Assistência Técnica! 💻` });
                await new Promise(resolve => setTimeout(resolve, 1500));
                await sock.sendMessage(remetente, { text: `Para agilizar o seu atendimento, me diga para qual equipamento você deseja suporte?` });
                await sock.sendMessage(remetente, { text: `1️⃣ PC (Computador / Notebook)\n2️⃣ Mac (Macbook / iMac)\n3️⃣ iPhone` });
                return; 
            }
        }

        // 5. Menu Multinível
        if (lead.etapa === 'AGUARDANDO_CATEGORIA') {
            let categoria = "";
            if (textoRecebido === '1') categoria = 'PC';
            else if (textoRecebido === '2') categoria = 'Mac';
            else if (textoRecebido === '3') categoria = 'iPhone';

            if (!categoria) return sock.sendMessage(remetente, { text: "Por favor, digite o *número* da opção desejada:\n\n1️⃣ PC\n2️⃣ Mac\n3️⃣ iPhone" });

            if (categoria === 'iPhone') {
                await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_DEFEITO', tipo_equipamento = 'iPhone', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
                await sock.sendMessage(remetente, { text: "Qual serviço o seu iPhone precisa?\n\n1️⃣ Reset\n2️⃣ Troca de tela\n3️⃣ Troca de bateria\n4️⃣ Troca de vidro traseiro\n5️⃣ Troca de câmera\n6️⃣ Troca de alto-falante\n7️⃣ Troca de microfone\n8️⃣ Reparo de Face-ID\n9️⃣ Está reiniciando\n🔟 Não liga\n1️⃣1️⃣ Outros" });
            } else {
                await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_EQUIPAMENTO', tipo_equipamento = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [categoria, remetente]);
                if (categoria === 'PC') {
                    await sock.sendMessage(remetente, { text: "É um Notebook ou Computador de mesa?\n\n1️⃣ Notebook\n2️⃣ Computador (Desktop)" });
                } else if (categoria === 'Mac') {
                    await sock.sendMessage(remetente, { text: "Qual é o tipo do seu Mac?\n\n1️⃣ Macbook\n2️⃣ iMac" });
                }
            }
        }
        else if (lead.etapa === 'AGUARDANDO_EQUIPAMENTO') {
            let equip = "";
            if (lead.tipo_equipamento === 'PC') {
                if (textoRecebido === '1') equip = 'Notebook';
                else if (textoRecebido === '2') equip = 'Desktop';
            } else if (lead.tipo_equipamento === 'Mac') {
                if (textoRecebido === '1') equip = 'Macbook';
                else if (textoRecebido === '2') equip = 'iMac';
            }

            if (!equip) return sock.sendMessage(remetente, { text: "Por favor, digite 1 ou 2 para escolher o aparelho." });

            await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_DEFEITO', tipo_equipamento = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [equip, remetente]);

            if (equip === 'Notebook') await sock.sendMessage(remetente, { text: "Qual o problema do seu Notebook?\n\n1️⃣ Formatação\n2️⃣ Troca de tela\n3️⃣ Troca de bateria\n4️⃣ Troca de teclado\n5️⃣ Reparo de dobradiça / carcaça\n6️⃣ Instalação de SSD\n7️⃣ Upgrade de SSD\n8️⃣ Upgrade de memória\n9️⃣ Não liga\n🔟 Outros" });
            else if (equip === 'Desktop') await sock.sendMessage(remetente, { text: "Qual o problema do seu Computador?\n\n1️⃣ Formatação\n2️⃣ Instalação de SSD\n3️⃣ Upgrade de SSD\n4️⃣ Upgrade de memória\n5️⃣ Não liga\n6️⃣ Outros" });
            else if (equip === 'Macbook') await sock.sendMessage(remetente, { text: "Qual o problema do seu Macbook?\n\n1️⃣ Formatação\n2️⃣ Troca de tela\n3️⃣ Troca de bateria\n4️⃣ Troca de teclado\n5️⃣ Instalação de SSD\n6️⃣ Upgrade de SSD\n7️⃣ Upgrade de memória\n8️⃣ Não liga\n9️⃣ Outros" });
            else if (equip === 'iMac') await sock.sendMessage(remetente, { text: "Qual o problema do seu iMac?\n\n1️⃣ Formatação\n2️⃣ Instalação de SSD\n3️⃣ Upgrade de SSD\n4️⃣ Upgrade de memória\n5️⃣ Não liga\n6️⃣ Outros" });
        }
        else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
            const eq = lead.tipo_equipamento;
            const t = textoRecebido;
            let opcoes = {};

            if (eq === 'iPhone') opcoes = { '1':'Reset', '2':'Troca de tela', '3':'Troca de bateria', '4':'Troca de vidro traseiro', '5':'Troca de câmera', '6':'Troca de alto-falante', '7':'Troca de microfone', '8':'Reparo de Face-ID', '9':'Está reiniciando', '10':'Não liga', '11':'Outros' };
            else if (eq === 'Notebook') opcoes = { '1':'Formatação', '2':'Troca de tela', '3':'Troca de bateria', '4':'Troca de teclado', '5':'Reparo de dobradiça / carcaça', '6':'Instalação de SSD', '7':'Upgrade de SSD', '8':'Upgrade de memória', '9':'Não liga', '10':'Outros' };
            else if (eq === 'Desktop') opcoes = { '1':'Formatação', '2':'Instalação de SSD', '3':'Upgrade de SSD', '4':'Upgrade de memória', '5':'Não liga', '6':'Outros' };
            else if (eq === 'Macbook') opcoes = { '1':'Formatação', '2':'Troca de tela', '3':'Troca de bateria', '4':'Troca de teclado', '5':'Instalação de SSD', '6':'Upgrade de SSD', '7':'Upgrade de memória', '8':'Não liga', '9':'Outros' };
            else if (eq === 'iMac') opcoes = { '1':'Formatação', '2':'Instalação de SSD', '3':'Upgrade de SSD', '4':'Upgrade de memória', '5':'Não liga', '6':'Outros' };

            if (!opcoes[t]) return sock.sendMessage(remetente, { text: "Por favor, digite o número correspondente ao serviço desejado na lista acima." });
            
            const defeito = opcoes[t];

            if (defeito === 'Reparo de dobradiça / carcaça') {
                await db.run(`UPDATE leads SET etapa = 'ATENDIMENTO_HUMANO', tipo_defeito = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [defeito, remetente]);
                await sock.sendMessage(remetente, { text: `Manda uma foto ou vídeo pra gente te passar o valor do reparo.` });
            } else {
                await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_MODELO', tipo_defeito = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [defeito, remetente]);
                await sock.sendMessage(remetente, { text: `Para finalizar, qual é a marca e o modelo exato do seu ${eq}?` });
            }
        }
        else if (lead.etapa === 'AGUARDANDO_MODELO') {
            const modelo = textoRecebido;
            await db.run(`UPDATE leads SET etapa = 'ATENDIMENTO_HUMANO', modelo_aparelho = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [modelo, remetente]);
            await sock.sendMessage(remetente, { text: `Obrigado! Já anotei aqui: ${lead.tipo_equipamento} - ${lead.tipo_defeito} (${modelo}).\n\nUm técnico já vai assumir seu atendimento para passar uma prévia do orçamento.` });
        }
        else if (lead.etapa === 'ATENDIMENTO_HUMANO') {
            await db.run(`UPDATE leads SET ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
        }
    });

    // ==============================================================
    // CÉREBRO 2: REMARKETING AUTOMÁTICO (RODA A CADA HORA)
    // ==============================================================
    cron.schedule('0 * * * *', async () => {
        console.log("[CRON] Verificando leads abandonados...");
        
        const leadsAbandonados = await db.all(`
            SELECT * FROM leads 
            WHERE (etapa = 'AGUARDANDO_CATEGORIA' OR etapa = 'AGUARDANDO_EQUIPAMENTO' OR etapa = 'AGUARDANDO_DEFEITO' OR etapa = 'AGUARDANDO_MODELO')
            AND ultima_interacao <= datetime('now', '-2 hours')
        `);

        if (leadsAbandonados.length === 0) {
            console.log("[CRON] Nenhum lead precisando de remarketing no momento.");
            return;
        }

        console.log(`[CRON] Encontrados ${leadsAbandonados.length} leads. Iniciando disparos...`);

        for (const lead of leadsAbandonados) {
            let mensagens = [];

            if (lead.etapa === 'AGUARDANDO_CATEGORIA') {
                mensagens = [
                    "Oi! Notei que você iniciou o atendimento mais cedo, mas a correria atrapalhou, né? 😅",
                    "Qualquer problema que você esteja tendo, a gente resolve.",
                    "Para agilizar, de qual aparelho estamos falando (PC, Mac ou iPhone)?"
                ];
            } 
            else if (lead.etapa === 'AGUARDANDO_EQUIPAMENTO') {
                mensagens = [
                    `Oi de novo! Vi que o seu aparelho é um ${lead.tipo_equipamento}, mas faltou me dizer qual é o aparelho.`,
                    "Consegue me confirmar qual é o equipamento?"
                ];
            } 
            else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
                mensagens = [
                    `Oi de novo! Vi aqui que você precisa de ajuda com seu ${lead.tipo_equipamento}, mas acabou não escolhendo o serviço.`,
                    "Me fala o que aconteceu (Tela, Bateria, Teclado...)",
                    "Se for mais de um problema, me fala todos que você quer resolver!",
                    "Se for reparo de carcaça ou dobradiça pode me enviar fotos ou videos, que eu consigo te passar o orçamento!" 
                ];
            }
            else if (lead.etapa === 'AGUARDANDO_MODELO') {
                mensagens = [
                    `Oi! Vi que você precisa de um orçamento para ${lead.tipo_defeito} no seu ${lead.tipo_equipamento}...`,
                    "Mas faltou só a marca e o modelo para eu te passar uma prévia do valor!",
                    "Consegue me mandar a marca e o modelo exato do aparelho?"
                ];
            }

            try {
                for (const txt of mensagens) {
                    await sock.sendMessage(lead.telefone, { text: txt });
                    await new Promise(resolve => setTimeout(resolve, 1500));
                }

                await db.run(`UPDATE leads SET etapa = 'REMARKETING_ENVIADO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [lead.telefone]);
                console.log(`[CRON] Remarketing enviado para ${lead.telefone}`);
                
                await new Promise(resolve => setTimeout(resolve, 5000));
                
            } catch (erro) {
                console.error(`[ERRO] Falha ao enviar para ${lead.telefone}:`, erro);
            }
        }
    });
}

iniciarBot();
