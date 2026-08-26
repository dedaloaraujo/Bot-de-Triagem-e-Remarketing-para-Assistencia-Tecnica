const sqlite3 = require('sqlite3');
const { open } = require('sqlite');

async function iniciarBanco() {
    const db = await open({
        filename: './database.sqlite',
        driver: sqlite3.Database
    });

    await db.exec(`
        CREATE TABLE IF NOT EXISTS leads (
            telefone TEXT PRIMARY KEY,
            etapa TEXT,
            tipo_equipamento TEXT,
            tipo_defeito TEXT,
            modelo_aparelho TEXT,
            origem TEXT, 
            ultima_interacao DATETIME
        )
    `);

    return db;
}

module.exports = { iniciarBanco };
