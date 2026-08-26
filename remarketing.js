const cron = require('node-cron');
const { iniciarBanco } = require('./database.js');
const { makeWASocket, useMultiFileAuthState } = require('@whiskeysockets/baileys');

// Função isolada apenas para conectar e enviar mensagens avulsas
async function iniciarEnvioRemarketing() {
    const { state } = await useMultiFileAuthState('auth_info_baileys');
    
    const sock = makeWASocket({ 
        auth: state, 
        printQRInTerminal: false // Não precisa de QR aqui, ele usa a sessão já salva pelo index.js
    });

    // Dá um tempo curto para o Baileys conectar e depois encerra a função
    await new Promise(resolve => setTimeout(resolve, 3000));
    return sock;
}

async function rodarRemarketing() {
    console.log("[CRON] Verificando leads abandonados...");
    const db = await iniciarBanco();
    
    // Busca clientes que estão travados na triagem e cuja última interação foi há mais de 4 horas
    // Usa o modificador '-4 hours' nativo do SQLite
    const leadsAbandonados = await db.all(`
        SELECT * FROM leads 
        WHERE (etapa = 'AGUARDANDO_EQUIPAMENTO' OR etapa = 'AGUARDANDO_DEFEITO')
        AND ultima_interacao <= datetime('now', '-4 hours')
    `);

    if (leadsAbandonados.length === 0) {
        console.log("[CRON] Nenhum lead precisando de remarketing agora.");
        return;
    }

    console.log(`[CRON] Encontrados ${leadsAbandonados.length} leads. Iniciando disparos...`);
    
    const sock = await iniciarEnvioRemarketing();

    for (const lead of leadsAbandonados) {
        let mensagem = "";

        if (lead.etapa === 'AGUARDANDO_EQUIPAMENTO') {
            mensagem = "Oi! Notei que você iniciou o atendimento mais cedo, mas a correria do dia a dia atrapalhou, né? 😅\n\nQualquer problema que você esteja tendo, a gente resolve. Para agilizar, o seu equipamento é um Macbook ou um Notebook Padrão?";
        } else if (lead.etapa === 'AGUARDANDO_DEFEITO') {
            mensagem = `Oi de novo! Vi aqui que você tem um ${lead.tipo_equipamento}, mas não me confirmou o defeito.\n\nMe fala qual é o problema (Tela, Teclado, Bateria, Carcaça...). Se mandar uma foto ou áudio explicando, consigo te passar uma estimativa de preço bem rápida!`;
        }

        try {
            await sock.sendMessage(lead.telefone, { text: mensagem });
            
            // Atualiza o banco para ele não receber a mesma mensagem de novo na próxima hora
            // Jogamos ele para 'REMARKETING_ENVIADO'
            await db.run(`UPDATE leads SET etapa = 'REMARKETING_ENVIADO', ultima_interacao = CURRENT_TIMESTAMP WHERE telefone = ?`, [lead.telefone]);
            
            console.log(`[CRON] Remarketing enviado para ${lead.telefone}`);
            
            // Dá um delay de segurança entre envios para o WhatsApp não te bloquear por SPAM (ex: 5 segundos)
            await new Promise(resolve => setTimeout(resolve, 5000));
            
        } catch (erro) {
            console.error(`[ERRO] Falha ao enviar para ${lead.telefone}:`, erro);
        }
    }
}

// Configura o Cron Job para rodar a cada hora (ex: 09:00, 10:00, 11:00...)
// '0 * * * *' significa "no minuto zero de toda hora".
cron.schedule('0 * * * *', () => {
    rodarRemarketing();
});

console.log("Serviço de Remarketing agendado. Rodando em background...");
