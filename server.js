const express = require('express');
const path = require('path');
const mysql = require('mysql2/promise');
const session = require('express-session');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const multer = require('multer');

require('dotenv').config();

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const CALIFICACION_MINIMA = 70;

const db = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    dateStrings: true
});

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }
});

const TIPOS_ARCHIVO = {
    'application/pdf': '.pdf',
    'text/csv': '.csv',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx'
};

app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));

app.use(session({
    name: 'sceoss.sid',
    secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: false,
        maxAge: 8 * 60 * 60 * 1000
    }
}));

app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

const rutaAsync = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function consultar(sql, parametros = []) {
    const [filas] = await db.execute(sql, parametros);
    return filas;
}

function errorHTTP(mensaje, estado = 400) {
    const error = new Error(mensaje);
    error.status = estado;
    throw error;
}

function texto(valor, maximo = 150) {
    if (typeof valor !== 'string' || !valor.trim() || valor.trim().length > maximo) {
        errorHTTP('Revisa los campos de texto.');
    }
    return valor.trim();
}

function entero(valor, minimo = 1, maximo = 2147483647) {
    if (valor === '' || valor === null || valor === undefined || !['number', 'string'].includes(typeof valor)) {
        errorHTTP('Introduce un número válido.');
    }
    const numero = Number(valor);
    if (!Number.isInteger(numero) || numero < minimo || numero > maximo) {
        errorHTTP('Introduce un número válido.');
    }
    return numero;
}

function fechaValida(valor) {
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
        errorHTTP('Introduce una fecha válida.');
    }
    const fecha = new Date(valor + 'T00:00:00Z');
    if (Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== valor) {
        errorHTTP('Introduce una fecha válida.');
    }
    return valor;
}

function passwordValido(password) {
    return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password, 'utf8') <= 72;
}

function escapeHtml(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

function mostrarMensaje(res, titulo, mensaje, destino = '/', estado = 200) {
    const clase = estado >= 400 ? 'aviso-error' : 'aviso-ok';
    res.status(estado).send(`
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <link rel="stylesheet" href="/styles.css">
            <title>${escapeHtml(titulo)}</title>
        </head>
        <body>
            <main class="acceso">
                <h1>${escapeHtml(titulo)}</h1>
                <p class="${clase}">${escapeHtml(mensaje)}</p>
                <a href="${escapeHtml(destino)}">Continuar</a>
            </main>
        </body>
        </html>
    `);
}

function requireLogin(req, res, next) {
    if (!req.session.userId) {
        if (req.path.startsWith('/api/') || req.path === '/tipo-usuario') {
            return res.status(401).json({ error: 'Debes iniciar sesión.' });
        }
        return res.redirect('/login');
    }
    next();
}

function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.session.userId) {
            return res.status(401).json({ error: 'Debes iniciar sesión.' });
        }
        if (!roles.includes(req.session.tipoUsuario)) {
            return res.status(403).json({ error: 'No tienes permiso para esta operación.' });
        }
        next();
    };
}

app.get('/styles.css', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'styles.css'));
});

app.get(['/login', '/login.html'], (req, res) => {
    if (req.session.userId) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get(['/registro', '/registro.html'], (req, res) => {
    if (req.session.userId) return res.redirect('/');
    res.sendFile(path.join(__dirname, 'public', 'registro.html'));
});

app.post('/registrar', rutaAsync(async (req, res) => {
    const nombre = texto(req.body.nombre_usuario, 50);
    const password = req.body.password;
    const codigo = texto(req.body.codigo_acceso, 64);

    if (!passwordValido(password)) {
        return mostrarMensaje(res, 'Contraseña inválida', 'Utiliza al menos 8 caracteres y máximo 72 bytes.', '/registro', 400);
    }

    const hash = await bcrypt.hash(password, 10);
    const conexion = await db.getConnection();

    try {
        await conexion.beginTransaction();
        const [codigos] = await conexion.execute(
            'SELECT tipo_usuario, id_alumno FROM codigos_acceso WHERE codigo = ? FOR UPDATE',
            [codigo]
        );
        if (!codigos.length) errorHTTP('Código de registro inválido o utilizado.');

        const registro = codigos[0];
        if (!['docente', 'servicio_social', 'alumno'].includes(registro.tipo_usuario)) {
            errorHTTP('Código de acceso no autorizado.');
        }
        if (registro.tipo_usuario === 'alumno' && !registro.id_alumno) {
            errorHTTP('El código no está vinculado a un alumno.');
        }

        await conexion.execute(
            'INSERT INTO usuarios (nombre_usuario, password_hash, tipo_usuario, id_alumno) VALUES (?, ?, ?, ?)',
            [nombre, hash, registro.tipo_usuario, registro.id_alumno]
        );
        await conexion.execute('DELETE FROM codigos_acceso WHERE codigo = ?', [codigo]);
        await conexion.commit();

        mostrarMensaje(res, 'Registro exitoso', 'Tu cuenta fue creada correctamente.', '/login');
    } catch (error) {
        await conexion.rollback();
        throw error;
    } finally {
        conexion.release();
    }
}));

app.post('/login', rutaAsync(async (req, res) => {
    const nombre = texto(req.body.nombre_usuario, 50);
    const password = req.body.password;

    if (typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 72) {
        errorHTTP('Introduce una contraseña válida.');
    }

    const usuarios = await consultar(
        'SELECT id, nombre_usuario, password_hash, tipo_usuario, id_alumno FROM usuarios WHERE nombre_usuario = ?',
        [nombre]
    );
    const usuario = usuarios[0];

    if (!usuario || !(await bcrypt.compare(password, usuario.password_hash))) {
        return mostrarMensaje(res, 'Acceso denegado', 'Usuario o contraseña incorrectos.', '/login', 401);
    }

    await new Promise((resolve, reject) => {
        req.session.regenerate(err => (err ? reject(err) : resolve()));
    });

    req.session.userId = usuario.id;
    req.session.nombreUsuario = usuario.nombre_usuario;
    req.session.tipoUsuario = usuario.tipo_usuario;
    req.session.idAlumno = usuario.id_alumno;

    await new Promise((resolve, reject) => {
        req.session.save(err => (err ? reject(err) : resolve()));
    });

    res.redirect('/');
}));

app.use(requireLogin);

app.get('/tipo-usuario', (req, res) => {
    res.json({
        id: req.session.userId,
        nombre_usuario: req.session.nombreUsuario,
        tipo_usuario: req.session.tipoUsuario,
        id_alumno: req.session.idAlumno
    });
});

app.get('/api/catalogos', requireRole('admin', 'docente', 'servicio_social'), rutaAsync(async (req, res) => {
    const rol = req.session.tipoUsuario;
    let alumnos = [], materias = [], periodos = [], grupos = [], docentes = [];

    if (rol === 'admin') {
        alumnos = await consultar('SELECT * FROM alumno ORDER BY nombre_completo');
        materias = await consultar('SELECT * FROM materia ORDER BY nombre_materia');
        periodos = await consultar('SELECT * FROM periodo ORDER BY nombre DESC');
        grupos = await consultar('SELECT * FROM grupo ORDER BY nombre');
        docentes = await consultar("SELECT id, nombre_usuario FROM usuarios WHERE tipo_usuario = 'docente' ORDER BY nombre_usuario");
    }

    if (rol === 'docente') {
        alumnos = await consultar(
            `SELECT DISTINCT a.* FROM alumno a
             INNER JOIN inscripcion i ON a.id_alumno = i.id_alumno
             INNER JOIN grupo g ON i.id_grupo = g.id_grupo
             WHERE g.docente_id = ? ORDER BY a.nombre_completo`,
            [req.session.userId]
        );
        grupos = await consultar('SELECT * FROM grupo WHERE docente_id = ? ORDER BY nombre', [req.session.userId]);
        materias = await consultar(
            `SELECT DISTINCT m.* FROM materia m
             INNER JOIN grupo g ON m.id_materia = g.id_materia
             WHERE g.docente_id = ?`,
            [req.session.userId]
        );
        periodos = await consultar(
            `SELECT DISTINCT p.* FROM periodo p
             INNER JOIN grupo g ON p.id_periodo = g.id_periodo
             WHERE g.docente_id = ?`,
            [req.session.userId]
        );
    }

    if (rol === 'servicio_social') {
        alumnos = await consultar('SELECT * FROM alumno ORDER BY nombre_completo');
    }

    res.json({ alumnos, materias, periodos, grupos, docentes });
}));

app.post('/api/alumnos', requireRole('admin'), rutaAsync(async (req, res) => {
    const matricula = texto(req.body.matricula, 30);
    const nombre = texto(req.body.nombre_completo, 150);
    const carrera = texto(req.body.carrera, 100);
    const semestre = entero(req.body.semestre, 1, 20);
    const horas = entero(req.body.horas_servicio_requeridas, 0, 10000);

    await consultar(
        'INSERT INTO alumno (matricula, nombre_completo, carrera, semestre, horas_servicio_requeridas) VALUES (?, ?, ?, ?, ?)',
        [matricula, nombre, carrera, semestre, horas]
    );
    res.json({ mensaje: 'Alumno registrado correctamente.' });
}));

app.get('/api/alumnos', requireRole('admin', 'docente', 'servicio_social'), rutaAsync(async (req, res) => {
    const busqueda = String(req.query.q || '').trim().slice(0, 150);
    let sql = `
        SELECT DISTINCT a.id_alumno, a.matricula, a.nombre_completo, a.carrera, a.semestre
        FROM alumno a
    `;
    const parametros = [];

    if (req.session.tipoUsuario === 'docente') {
        sql += `
            INNER JOIN inscripcion i ON a.id_alumno = i.id_alumno
            INNER JOIN grupo g ON i.id_grupo = g.id_grupo
            WHERE g.docente_id = ?
        `;
        parametros.push(req.session.userId);
    } else {
        sql += ' WHERE 1 = 1 ';
    }

    sql += `
        AND (LOCATE(?, a.matricula) > 0 OR LOCATE(?, a.nombre_completo) > 0 OR ? = '')
        ORDER BY a.nombre_completo LIMIT 100
    `;
    parametros.push(busqueda, busqueda, busqueda);

    res.json(await consultar(sql, parametros));
}));

app.post('/api/materias', requireRole('admin'), rutaAsync(async (req, res) => {
    const clave = texto(req.body.clave_materia, 30);
    const nombre = texto(req.body.nombre_materia, 100);
    const creditos = entero(req.body.creditos, 0, 100);
    await consultar('INSERT INTO materia (clave_materia, nombre_materia, creditos) VALUES (?, ?, ?)', [clave, nombre, creditos]);
    res.json({ mensaje: 'Materia registrada correctamente.' });
}));

app.post('/api/periodos', requireRole('admin'), rutaAsync(async (req, res) => {
    const nombre = texto(req.body.nombre, 50);
    await consultar('INSERT INTO periodo (nombre) VALUES (?)', [nombre]);
    res.json({ mensaje: 'Periodo registrado correctamente.' });
}));

app.post('/api/grupos', requireRole('admin'), rutaAsync(async (req, res) => {
    const nombre = texto(req.body.nombre, 30);
    const materia = entero(req.body.id_materia);
    const periodo = entero(req.body.id_periodo);
    const docente = entero(req.body.docente_id);

    const docentes = await consultar("SELECT id FROM usuarios WHERE id = ? AND tipo_usuario = 'docente'", [docente]);
    if (!docentes.length) errorHTTP('Selecciona un docente válido.');

    await consultar('INSERT INTO grupo (nombre, id_materia, id_periodo, docente_id) VALUES (?, ?, ?, ?)', [nombre, materia, periodo, docente]);
    res.json({ mensaje: 'Grupo creado correctamente.' });
}));

app.post('/api/inscripciones', requireRole('admin'), rutaAsync(async (req, res) => {
    const alumno = entero(req.body.id_alumno);
    const grupo = entero(req.body.id_grupo);
    await consultar('INSERT INTO inscripcion (id_grupo, id_alumno) VALUES (?, ?)', [grupo, alumno]);
    res.json({ mensaje: 'Alumno inscrito correctamente.' });
}));

app.post('/api/codigos', requireRole('admin'), rutaAsync(async (req, res) => {
    const rol = req.body.tipo_usuario;
    if (!['docente', 'servicio_social', 'alumno'].includes(rol)) errorHTTP('Tipo de usuario inválido.');

    let alumno = null;
    if (rol === 'alumno') {
        alumno = entero(req.body.id_alumno);
        const alumnos = await consultar('SELECT id_alumno FROM alumno WHERE id_alumno = ?', [alumno]);
        if (!alumnos.length) errorHTTP('El alumno no existe.');
        const cuentas = await consultar('SELECT id FROM usuarios WHERE id_alumno = ?', [alumno]);
        if (cuentas.length) errorHTTP('El alumno ya tiene una cuenta.');
    }

    const codigo = crypto.randomBytes(12).toString('hex').toUpperCase();
    await consultar('INSERT INTO codigos_acceso (codigo, tipo_usuario, id_alumno) VALUES (?, ?, ?)', [codigo, rol, alumno]);
    res.json({ codigo, mensaje: 'Código generado correctamente.' });
}));

app.post('/api/evaluaciones', requireRole('admin', 'docente'), rutaAsync(async (req, res) => {
    const alumno = entero(req.body.id_alumno);
    const grupo = entero(req.body.id_grupo);
    const tipo = req.body.tipo_examen;
    const fecha = fechaValida(req.body.fecha_aplicacion);

    if (!['ordinario', 'regularizacion'].includes(tipo)) errorHTTP('Tipo de examen inválido.');

    let calificacion = null;
    let estado = 'pendiente';

    if (req.body.calificacion !== '' && req.body.calificacion !== null && req.body.calificacion !== undefined) {
        calificacion = Number(req.body.calificacion);
        if (!Number.isFinite(calificacion) || calificacion < 0 || calificacion > 100) {
            errorHTTP('La calificación debe estar entre 0 y 100.');
        }
        calificacion = Math.round(calificacion * 100) / 100;
        estado = calificacion >= CALIFICACION_MINIMA ? 'aprobado' : 'reprobado';
    }

    const grupos = await consultar('SELECT id_materia, docente_id FROM grupo WHERE id_grupo = ?', [grupo]);
    if (!grupos.length) errorHTTP('El grupo no existe.');
    const grupoActual = grupos[0];

    if (req.session.tipoUsuario === 'docente' && grupoActual.docente_id !== req.session.userId) {
        errorHTTP('No puedes modificar evaluaciones de otro docente.', 403);
    }

    const inscripciones = await consultar('SELECT id_alumno FROM inscripcion WHERE id_alumno = ? AND id_grupo = ?', [alumno, grupo]);
    if (!inscripciones.length) errorHTTP('El alumno no está inscrito en este grupo.');

    const conexion = await db.getConnection();
    try {
        await conexion.beginTransaction();
        await conexion.execute('SELECT id_alumno FROM inscripcion WHERE id_alumno = ? AND id_grupo = ? FOR UPDATE', [alumno, grupo]);

        if (tipo === 'regularizacion') {
            const [ordinarios] = await conexion.execute(
                "SELECT estado, fecha_aplicacion FROM evaluacion WHERE id_alumno = ? AND id_grupo = ? AND tipo_examen = 'ordinario'",
                [alumno, grupo]
            );
            if (!ordinarios.length || ordinarios[0].estado !== 'reprobado') {
                errorHTTP('El alumno debe tener un ordinario reprobado.');
            }
            if (fecha < ordinarios[0].fecha_aplicacion) {
                errorHTTP('La regularización no puede ser anterior al ordinario.');
            }
        }

        if (tipo === 'ordinario') {
            const [registros] = await conexion.execute(
                "SELECT fecha_aplicacion FROM evaluacion WHERE id_alumno = ? AND id_grupo = ? AND tipo_examen = 'regularizacion'",
                [alumno, grupo]
            );
            if (registros.length && (estado !== 'reprobado' || fecha > registros[0].fecha_aplicacion)) {
                errorHTTP('Existe una regularización vinculada. No se puede realizar este cambio.');
            }
        }

        await conexion.execute(
            `INSERT INTO evaluacion (id_alumno, id_materia, id_grupo, tipo_examen, fecha_aplicacion, calificacion, estado)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                fecha_aplicacion = VALUES(fecha_aplicacion),
                calificacion = VALUES(calificacion),
                estado = VALUES(estado)`,
            [alumno, grupoActual.id_materia, grupo, tipo, fecha, calificacion, estado]
        );

        await conexion.commit();
        res.json({ mensaje: 'Evaluación guardada correctamente.', estado });
    } catch (error) {
        await conexion.rollback();
        throw error;
    } finally {
        conexion.release();
    }
}));

app.post('/api/servicio', requireRole('admin', 'servicio_social'), rutaAsync(async (req, res) => {
    const alumno = entero(req.body.id_alumno);
    const institucion = texto(req.body.institucion, 150);
    const fecha = fechaValida(req.body.fecha_inicio);
    const horas = entero(req.body.horas_acumuladas, 0, 10000);
    const estado = req.body.estado_servicio;

    if (!['pendiente', 'validado'].includes(estado)) errorHTTP('Estado de servicio social inválido.');

    const idServicio = req.body.id_servicio;
    if (idServicio !== '' && idServicio !== null && idServicio !== undefined) {
        const id = entero(idServicio);
        const resultado = await consultar(
            `UPDATE servicio_social
             SET institucion = ?, fecha_inicio = ?, horas_acumuladas = ?, estado_servicio = ?
             WHERE id_servicio = ? AND id_alumno = ?`,
            [institucion, fecha, horas, estado, id, alumno]
        );
        if (!resultado.affectedRows) {
            errorHTTP('El registro no existe o pertenece a otro alumno.', 404);
        }
    } else {
        await consultar(
            'INSERT INTO servicio_social (id_alumno, institucion, fecha_inicio, horas_acumuladas, estado_servicio) VALUES (?, ?, ?, ?, ?)',
            [alumno, institucion, fecha, horas, estado]
        );
    }

    res.json({ mensaje: 'Servicio social guardado correctamente.' });
}));

app.post('/api/archivos', requireRole('admin', 'servicio_social'), upload.single('archivo'), rutaAsync(async (req, res) => {
    if (!req.file || !TIPOS_ARCHIVO[req.file.mimetype]) {
        errorHTTP('Sube un archivo válido en formato PDF, CSV o Excel (.xlsx).');
    }
    const idAlumno = req.body.id_alumno ? entero(req.body.id_alumno) : null;

    await consultar(
        'INSERT INTO archivos_adjuntos (id_alumno, nombre_original, mime_type, tamano_bytes, contenido) VALUES (?, ?, ?, ?, ?)',
        [idAlumno, req.file.originalname, req.file.mimetype, req.file.size, req.file.buffer]
    );

    res.json({ mensaje: 'Archivo guardado en el servidor y la base de datos.' });
}));

app.get('/api/archivos', requireRole('admin', 'docente', 'servicio_social', 'alumno'), rutaAsync(async (req, res) => {
    const filas = await consultar(
        'SELECT id_archivo, id_alumno, nombre_original, mime_type, tamano_bytes FROM archivos_adjuntos ORDER BY id_archivo DESC'
    );
    res.json(filas);
}));

app.get('/api/archivos/:id/descargar', requireRole('admin', 'docente', 'servicio_social', 'alumno'), rutaAsync(async (req, res) => {
    const id = entero(req.params.id);
    const filas = await consultar(
        'SELECT nombre_original, mime_type, contenido FROM archivos_adjuntos WHERE id_archivo = ?',
        [id]
    );
    if (!filas.length) errorHTTP('Archivo no encontrado.', 404);

    const doc = filas[0];
    res.setHeader('Content-Type', doc.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.nombre_original)}"`);
    res.send(doc.contenido);
}));

async function obtenerPendientes(idAlumno = null, idDocente = null) {
    let sql = `
        SELECT
            a.matricula, a.nombre_completo, m.nombre_materia,
            p.nombre AS periodo, g.nombre AS grupo,
            e.calificacion AS calificacion_ordinaria,
            CASE
                WHEN r.id_evaluacion IS NULL THEN 'Sin programar'
                WHEN r.estado = 'reprobado' THEN 'Regularización no aprobada'
                ELSE 'Pendiente de aplicación'
            END AS estado
        FROM evaluacion e
        INNER JOIN alumno a ON e.id_alumno = a.id_alumno
        INNER JOIN materia m ON e.id_materia = m.id_materia
        INNER JOIN grupo g ON e.id_grupo = g.id_grupo
        INNER JOIN periodo p ON g.id_periodo = p.id_periodo
        LEFT JOIN evaluacion r
            ON r.id_alumno = e.id_alumno AND r.id_grupo = e.id_grupo AND r.tipo_examen = 'regularizacion'
        WHERE e.tipo_examen = 'ordinario' AND e.estado = 'reprobado'
        AND (r.id_evaluacion IS NULL OR r.estado <> 'aprobado')
    `;
    const parametros = [];
    if (idAlumno !== null) {
        sql += ' AND e.id_alumno = ? ';
        parametros.push(idAlumno);
    }
    if (idDocente !== null) {
        sql += ' AND g.docente_id = ? ';
        parametros.push(idDocente);
    }
    sql += ' ORDER BY a.nombre_completo ';
    return consultar(sql, parametros);
}

app.get('/api/estatus/:id', requireRole('admin', 'docente', 'servicio_social', 'alumno'), rutaAsync(async (req, res) => {
    const id = entero(req.params.id);
    const rol = req.session.tipoUsuario;

    if (rol === 'alumno' && Number(req.session.idAlumno) !== id) {
        errorHTTP('No puedes consultar el historial de otro alumno.', 403);
    }

    if (rol === 'docente') {
        const permisos = await consultar(
            'SELECT i.id_alumno FROM inscripcion i INNER JOIN grupo g ON i.id_grupo = g.id_grupo WHERE i.id_alumno = ? AND g.docente_id = ? LIMIT 1',
            [id, req.session.userId]
        );
        if (!permisos.length) errorHTTP('Este alumno no pertenece a tus grupos.', 403);
    }

    const alumnos = await consultar('SELECT * FROM alumno WHERE id_alumno = ?', [id]);
    if (!alumnos.length) errorHTTP('Alumno no encontrado.', 404);
    const alumno = alumnos[0];

    let evaluaciones = [], pendientes = [], servicio = [], horas = 0, faltantes = 0;

    if (rol !== 'servicio_social') {
        let sql = `
            SELECT m.nombre_materia AS materia, p.nombre AS periodo, g.nombre AS grupo,
                   e.tipo_examen, e.fecha_aplicacion, e.calificacion, e.estado
            FROM evaluacion e
            INNER JOIN materia m ON e.id_materia = m.id_materia
            INNER JOIN grupo g ON e.id_grupo = g.id_grupo
            INNER JOIN periodo p ON g.id_periodo = p.id_periodo
            WHERE e.id_alumno = ?
        `;
        const parametros = [id];
        if (rol === 'docente') {
            sql += ' AND g.docente_id = ? ';
            parametros.push(req.session.userId);
        }
        sql += ' ORDER BY e.fecha_aplicacion DESC ';
        evaluaciones = await consultar(sql, parametros);
        pendientes = await obtenerPendientes(id, rol === 'docente' ? req.session.userId : null);
    }

    if (rol !== 'docente') {
        servicio = await consultar(
            'SELECT id_servicio, institucion, fecha_inicio, horas_acumuladas, estado_servicio FROM servicio_social WHERE id_alumno = ? ORDER BY fecha_inicio DESC',
            [id]
        );
        horas = servicio.reduce((total, r) => (r.estado_servicio === 'validado' ? total + Number(r.horas_acumuladas) : total), 0);
        faltantes = Math.max(0, Number(alumno.horas_servicio_requeridas) - horas);
    }

    res.json({ alumno, evaluaciones, pendientes, servicio, horas, faltantes });
}));

app.get('/api/reportes', requireRole('admin'), rutaAsync(async (req, res) => {
    const regularizacion = await obtenerPendientes();

    const servicio = await consultar(
        `SELECT
            a.matricula, a.nombre_completo,
            a.horas_servicio_requeridas AS horas_requeridas,
            COALESCE(SUM(CASE WHEN s.estado_servicio = 'validado' THEN s.horas_acumuladas ELSE 0 END), 0) AS horas_validadas,
            GREATEST(
                a.horas_servicio_requeridas - COALESCE(SUM(CASE WHEN s.estado_servicio = 'validado' THEN s.horas_acumuladas ELSE 0 END), 0),
                0
            ) AS horas_faltantes
         FROM alumno a
         LEFT JOIN servicio_social s ON a.id_alumno = s.id_alumno
         GROUP BY a.id_alumno, a.matricula, a.nombre_completo, a.horas_servicio_requeridas
         HAVING horas_faltantes > 0
         ORDER BY horas_faltantes DESC`
    );

    const vista = await consultar('SELECT * FROM vista_estatus_alumnos ORDER BY id_alumno');

    const indicadores = await consultar(
        `SELECT
            COUNT(*) AS alumnos_con_regularizacion_pendiente,
            COALESCE(AVG(horas_faltantes), 0) AS promedio_horas_faltantes,
            COALESCE(SUM(horas_faltantes), 0) AS total_horas_faltantes
         FROM vista_estatus_alumnos
         WHERE id_alumno IN (
             SELECT DISTINCT id_alumno FROM evaluacion WHERE tipo_examen = 'ordinario' AND estado = 'reprobado'
         )`
    );

    res.json({ regularizacion, servicio, vista, indicadores });
}));

app.post('/logout', (req, res, next) => {
    req.session.destroy(err => {
        if (err) return next(err);
        res.clearCookie('sceoss.sid', { path: '/' });
        res.redirect('/login');
    });
});

app.get('/inventario.html', requireRole('admin', 'docente', 'servicio_social'), (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'inventario.html'));
});

app.get(['/', '/index.html'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'Ruta no encontrada.' });
    }
    mostrarMensaje(res, 'Página no encontrada', 'La página solicitada no existe.', '/', 404);
});

app.use((error, req, res, next) => {
    console.error(error);
    const estado = error.status || 500;
    const mensaje = error.status ? error.message : 'Ocurrió un error en el servidor.';
    if (req.path.startsWith('/api/') || req.path === '/tipo-usuario') {
        return res.status(estado).json({ error: mensaje });
    }
    mostrarMensaje(res, 'Error', mensaje, req.session?.userId ? '/' : req.path === '/registrar' ? '/registro' : '/login', estado);
});

async function crearAdministrador() {
    const usuarios = await consultar("SELECT id, tipo_usuario FROM usuarios WHERE nombre_usuario = 'admin'");
    if (usuarios.length) {
        if (usuarios[0].tipo_usuario !== 'admin') {
            throw new Error('El nombre admin pertenece a una cuenta sin permisos administrativos.');
        }
        return;
    }

    const password = process.env.ADMIN_PASSWORD;
    if (!passwordValido(password)) {
        throw new Error('Configura ADMIN_PASSWORD en el archivo .env con al menos 8 caracteres y máximo 72 bytes.');
    }

    const hash = await bcrypt.hash(password, 10);
    await consultar("INSERT INTO usuarios (nombre_usuario, password_hash, tipo_usuario) VALUES ('admin', ?, 'admin')", [hash]);
}

async function iniciarServidor() {
    await consultar('SELECT 1');
    await crearAdministrador();
    app.listen(PORT, () => {
        console.log(`SCEO-SS iniciado en http://localhost:${PORT}`);
    });
}

iniciarServidor().catch(err => {
    console.error('Error al iniciar el servidor:', err.message);
    process.exitCode = 1;
});