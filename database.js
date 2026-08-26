const sqlite3 = require('sqlite3');
const { open } = require('sqlite');

async function iniciarBanco() {
    const db = await open({
        filename: './database.sqlite',
        driver: sqlite3.Database
    });

    // Cria a tabela caso ela não exista
    await db.exec(`
        CREATE TABLE IF NOT EXISTS leads (
            telefone TEXT PRIMARY KEY,
            etapa TEXT,
            tipo_equipamento TEXT,
            tipo_defeito TEXT,
            ultima_interacao DATETIME
        )
    `);

    return db;
}

module.exports = { iniciarBanco };
