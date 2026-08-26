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
        WHERE (etapa = 'AGUARDANDO_EQUIPAMENTO' OR etapa = 'AGUARDANDO_DEFEITO' OR etapa = 'AGUARDANDO_MODELO')
        AND ultima_interacao <= datetime('now', '-2 hours')
    `);

    if (leadsAbandonados.length === 0) {
        console.log("[CRON] Nenhum lead precisando de remarketing no momento.");
        return;
    }

    console.log(`[CRON] Encontrados ${leadsAbandonados.length} leads. Iniciando disparos...`);
    const sock = await iniciarEnvioRemarketing();

    for (const lead of leadsAbandonados) {
        let mensagem = "";

        if (lead.etapa === 'AGUARDANDO_EQUIPAMENTO') {
            mensagem = "Oi! Notei que você iniciou o atendimento mais cedo, mas a correria atrapalhou, né? 😅\n\nQualquer problema que você esteja tendo, a gente resolve. Para agilizar, qual é o seu equipamento (Notebook, Macbook ou iPhone)?";
        } 
        else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
            mensagem = `Oi de novo! Vi aqui que você precisa de ajuda com seu ${lead.tipo_equipamento}, mas acabou não escolhendo o serviço.\n\nMe fala o que aconteceu (Tela, Bateria, Teclado...). Pode mandar áudio ou foto se preferir!`;
        }
        else if (lead.etapa === 'AGUARDANDO_MODELO') {
            mensagem = `Oi! Vi que você precisa de um orçamento para ${lead.tipo_defeito} no seu ${lead.tipo_equipamento}, mas faltou só o modelo para eu te passar o valor certinho!\n\nConsegue me mandar o modelo exato do aparelho agora?`;
        }

        try {
            await sock.sendMessage(lead.telefone, { text: mensagem });
            await db.run(`UPDATE leads SET etapa = 'REMARKETING_ENVIADO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [lead.telefone]);
            console.log(`[CRON] Remarketing enviado para ${lead.telefone}`);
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
