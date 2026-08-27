const cron = require('node-cron');
const { iniciarBanco } = require('./database.js');
const { makeWASocket, useMultiFileAuthState } = require('@whiskeysockets/baileys');

async function iniciarEnvioRemarketing() {
    const { state } = await useMultiFileAuthState('auth_info_baileys');
    const sock = makeWASocket({ auth: state, printQRInTerminal: false });
    await new Promise(resolve => setTimeout(resolve, 3000));
    return sock;
}

async function rodarRemarketing() {
    console.log("[CRON] Verificando leads abandonados...");
    const db = await iniciarBanco();
    
    // Agora ele busca quem travou no equipamento, no defeito OU na hora de dar o modelo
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
    const sock = await iniciarEnvioRemarketing();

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
                    `Oi de novo! Vi que o seu aparelho é um ${lead.tipo_equipamento}, mas faltou me dizer qual é o aparelho certinho.`,
                    "Consegue me confirmar qual é o equipamento?"
                ];
            } 
            else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
                mensagens = [
                    `Oi de novo! Vi aqui que você precisa de ajuda com seu ${lead.tipo_equipamento}, mas acabou não escolhendo o serviço.`,
                    "Me fala o que aconteceu (Tela, Bateria, Teclado...)",
                    "Se for mais de um problema, me fala todos que você quer resolver!",
                    "Se for reparo de carcaça ou dobradiça pode me enviar fotos ou videos, que eu consigo te passar o orçamento certinho!" 
                ];
            }
            else if (lead.etapa === 'AGUARDANDO_MODELO') {
                mensagens = [
                    `Oi! Vi que você precisa de um orçamento para ${lead.tipo_defeito} no seu ${lead.tipo_equipamento}...`,
                    "Mas faltou só o modelo para eu te passar o valor certinho!",
                    "Consegue me mandar o modelo exato do aparelho?"
                ];
            }

            try {
                // Manda as mensagens da lista uma por uma, com pausa de 1.5s entre elas
                for (const txt of mensagens) {
                    await sock.sendMessage(lead.telefone, { text: txt });
                    await new Promise(resolve => setTimeout(resolve, 1500));
                }

                await db.run(`UPDATE leads SET etapa = 'REMARKETING_ENVIADO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [lead.telefone]);
                console.log(`[CRON] Remarketing enviado para ${lead.telefone}`);
                
                // Pausa de 5 segundos antes de mandar mensagem para o próximo cliente da fila
                await new Promise(resolve => setTimeout(resolve, 5000));
                
            } catch (erro) {
                console.error(`[ERRO] Falha ao enviar para ${lead.telefone}:`, erro);
            }
    }
}

cron.schedule('0 * * * *', () => {
    rodarRemarketing();
});

console.log("Serviço de Remarketing agendado. Rodando em background...");
