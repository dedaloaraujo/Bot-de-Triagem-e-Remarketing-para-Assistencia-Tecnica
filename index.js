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
        // Ignora status e ignora mensagens vindas de grupos (@g.us)
        if (!msg.message || msg.key.remoteJid === 'status@broadcast' || msg.key.remoteJid.endsWith('@g.us')) return;

        const remetente = msg.key.remoteJid;

        // SE A MENSAGEM FOI ENVIADA PELO SEU NÚMERO:
        if (msg.key.fromMe) {
            // Verifica se a mensagem NÃO foi enviada pelo robô (ID do Baileys começa com BAE5)
            // Se não começa com BAE5, significa que VOCÊ digitou no celular/WhatsApp Web.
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
            return; // Encerra aqui para o bot não tentar responder a si mesmo
        }

        const textoRecebido = (msg.message.conversation || msg.message.extendedTextMessage?.text || "").trim();
        
        // Puxa o cliente no banco de dados ANTES de olhar o relógio
        let lead = await db.get(`SELECT * FROM leads WHERE telefone = ?`, [remetente]);

        // --- 1. REGRA DE HORÁRIO COMERCIAL ---
        if (!isHorarioComercial()) {
            
            // Se for um cliente novo, ou se ele ainda NÃO recebeu o aviso de fora de horário hoje
            if (!lead || lead.etapa !== 'FORA_HORARIO') {
                const saudacao = getSaudacao(); 

                 await sock.sendMessage(remetente, { text: `${saudacao}!` });
                
                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 2
                await sock.sendMessage(remetente, { text: `Nossa assistência técnica atende de segunda a sexta, das 09h às 17h.` });
                
                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 3:
                await sock.sendMessage(remetente, { text: `Deixe os detalhes do seu aparelho e defeito aqui.` });

                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 4:
                await sock.sendMessage(remetente, { text: `Assim que possível entraremos em contato.` });
                             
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
            if (textoRecebido.includes('🛠️💻')) { defeito = 'a troca da tela'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('⌨️💻')) { defeito = 'a troca do teclado'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('🔋💻')) { defeito = 'a troca de bateria'; origem = 'ANUNCIO'; }
            else if (textoRecebido.includes('🩹💻')) { defeito = 'o Reparo de carcaça / dobradiças'; origem = 'ANUNCIO'; }

           // SE ELE VEIO DO ANÚNCIO (Achou os emojis)
            if (origem === 'ANUNCIO') {
                etapa = 'AGUARDANDO_MODELO'; 
                await db.run(
                    `INSERT INTO leads (telefone, etapa, tipo_equipamento, tipo_defeito, origem, ultima_interacao) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`, 
                    [remetente, etapa, equipamento, defeito, origem]
                );
                
                // Gera o "Bom dia", "Boa tarde" ou "Boa noite" dinamicamente
                const saudacao = getSaudacao(); 

                // Mensagem 1: Saudação
                await sock.sendMessage(remetente, { text: `${saudacao}!` });
                
                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 2: Confirmação do serviço
                await sock.sendMessage(remetente, { text: `Vi que você precisa fazer ${defeito} do seu ${equipamento}.` });
                
                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 3: Pergunta final
                await sock.sendMessage(remetente, { text: `Para eu te passar o valor, me diga: qual é o modelo exato do seu ${equipamento}?` });
                return; 
            }
            else {
                // SE ELE MANDOU UM "OI" NORMAL (Orgânico)                              
                const saudacao = getSaudacao(); 

                await db.run(`INSERT INTO leads (telefone, etapa, origem, ultima_interacao) VALUES (?, 'AGUARDANDO_CATEGORIA', 'ORGANICO', CURRENT_TIMESTAMP)`, [remetente]);
                
                // Mensagem 1: Saudação
                await sock.sendMessage(remetente, { text: `${saudacao}!` });
                
                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 2: 
                await sock.sendMessage(remetente, { text: `Bem-vindo à nossa Assistência Técnica! 💻` });
                
                // Pausa de 1,5 segundos
                await new Promise(resolve => setTimeout(resolve, 1500));

                // Mensagem 3:
                await sock.sendMessage(remetente, { text: `Para agilizar o seu atendimento, me diga para qual equipamento você deseja suporte?` });

                // Mensagem 4: Menu de opções
                await sock.sendMessage(remetente, { text: `1️⃣ PC (Computador / Notebook)\n2️⃣ Mac (Macbook / iMac)\n3️⃣ iPhone` });
                return; 
            }
        }

        // --- 3. FLUXO DE TRIAGEM (NÍVEIS MÚLTIPLOS) ---
        
        // NÍVEL 1: CATEGORIA PRINCIPAL
        if (lead.etapa === 'AGUARDANDO_CATEGORIA') {
            let categoria = "";
            if (textoRecebido === '1') categoria = 'PC';
            else if (textoRecebido === '2') categoria = 'Mac';
            else if (textoRecebido === '3') categoria = 'iPhone';

            if (!categoria) return sock.sendMessage(remetente, { text: "Por favor, digite o *número* da opção desejada:\n\n1️⃣ PC\n2️⃣ Mac\n3️⃣ iPhone" });

            if (categoria === 'iPhone') {
                // iPhone não tem sub-equipamento, pula direto pros defeitos
                await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_DEFEITO', tipo_equipamento = 'iPhone', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [remetente]);
                await sock.sendMessage(remetente, { text: "Qual serviço o seu iPhone precisa?\n\n1️⃣ Reset\n2️⃣ Troca de tela\n3️⃣ Troca de bateria\n4️⃣ Troca de vidro traseiro\n5️⃣ Troca de câmera\n6️⃣ Troca de alto-falante\n7️⃣ Troca de microfone\n8️⃣ Reparo de Face-ID\n9️⃣ Está reiniciando\n🔟 Não liga\n1️⃣1️⃣ Outros" });
            } else {
                // PC ou Mac vão para a escolha do equipamento
                await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_EQUIPAMENTO', tipo_equipamento = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [categoria, remetente]);
                
                if (categoria === 'PC') {
                    await sock.sendMessage(remetente, { text: "É um Notebook ou Computador de mesa?\n\n1️⃣ Notebook\n2️⃣ Computador (Desktop)" });
                } else if (categoria === 'Mac') {
                    await sock.sendMessage(remetente, { text: "Qual é o modelo do seu Mac?\n\n1️⃣ Macbook\n2️⃣ iMac" });
                }
            }
        }
        
        // NÍVEL 2: SUB-EQUIPAMENTO (Notebook, Desktop, Macbook, iMac)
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

            // Manda o menu de defeitos baseado na escolha
            if (equip === 'Notebook') await sock.sendMessage(remetente, { text: "Qual o problema do seu Notebook?\n\n1️⃣ Formatação\n2️⃣ Troca de tela\n3️⃣ Troca de bateria\n4️⃣ Troca de teclado\n5️⃣ Reparo de dobradiça / carcaça\n6️⃣ Instalação de SSD\n7️⃣ Upgrade de SSD\n8️⃣ Upgrade de memória\n9️⃣ Não liga\n🔟 Outros" });
            else if (equip === 'Desktop') await sock.sendMessage(remetente, { text: "Qual o problema do seu Computador?\n\n1️⃣ Formatação\n2️⃣ Instalação de SSD\n3️⃣ Upgrade de SSD\n4️⃣ Upgrade de memória\n5️⃣ Não liga\n6️⃣ Outros" });
            else if (equip === 'Macbook') await sock.sendMessage(remetente, { text: "Qual o problema do seu Macbook?\n\n1️⃣ Formatação\n2️⃣ Troca de tela\n3️⃣ Troca de bateria\n4️⃣ Troca de teclado\n5️⃣ Instalação de SSD\n6️⃣ Upgrade de SSD\n7️⃣ Upgrade de memória\n8️⃣ Não liga\n9️⃣ Outros" });
            else if (equip === 'iMac') await sock.sendMessage(remetente, { text: "Qual o problema do seu iMac?\n\n1️⃣ Formatação\n2️⃣ Instalação de SSD\n3️⃣ Upgrade de SSD\n4️⃣ Upgrade de memória\n5️⃣ Não liga\n6️⃣ Outros" });
        }
        
        // NÍVEL 3: ESCOLHA DO SERVIÇO/DEFEITO
        else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
            const eq = lead.tipo_equipamento;
            const t = textoRecebido;
            let opcoes = {};

            // Dicionário de serviços inteligente
            if (eq === 'iPhone') opcoes = { '1':'Reset', '2':'Troca de tela', '3':'Troca de bateria', '4':'Troca de vidro traseiro', '5':'Troca de câmera', '6':'Troca de alto-falante', '7':'Troca de microfone', '8':'Reparo de Face-ID', '9':'Está reiniciando', '10':'Não liga', '11':'Outros' };
            else if (eq === 'Notebook') opcoes = { '1':'Formatação', '2':'Troca de tela', '3':'Troca de bateria', '4':'Troca de teclado', '5':'Reparo de dobradiça / carcaça', '6':'Instalação de SSD', '7':'Upgrade de SSD', '8':'Upgrade de memória', '9':'Não liga', '10':'Outros' };
            else if (eq === 'Desktop') opcoes = { '1':'Formatação', '2':'Instalação de SSD', '3':'Upgrade de SSD', '4':'Upgrade de memória', '5':'Não liga', '6':'Outros' };
            else if (eq === 'Macbook') opcoes = { '1':'Formatação', '2':'Troca de tela', '3':'Troca de bateria', '4':'Troca de teclado', '5':'Instalação de SSD', '6':'Upgrade de SSD', '7':'Upgrade de memória', '8':'Não liga', '9':'Outros' };
            else if (eq === 'iMac') opcoes = { '1':'Formatação', '2':'Instalação de SSD', '3':'Upgrade de SSD', '4':'Upgrade de memória', '5':'Não liga', '6':'Outros' };

            // Se o cliente digitar um número inválido, o bot barra.
            if (!opcoes[t]) return sock.sendMessage(remetente, { text: "Por favor, digite o número correspondente ao serviço desejado na lista acima." });
            
            const defeito = opcoes[t];

            await db.run(`UPDATE leads SET etapa = 'AGUARDANDO_MODELO', tipo_defeito = ?, ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [defeito, remetente]);
            await sock.sendMessage(remetente, { text: `Perfeito! Para finalizar, qual é o modelo exato e o ano do seu ${eq}?` });
        }
        
        // NÍVEL 4: RECEBENDO O MODELO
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
