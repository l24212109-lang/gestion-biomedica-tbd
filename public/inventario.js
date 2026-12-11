const detalle = document.getElementById('detalle');

function tabla(destino, titulo, filas) {
    destino.append(el('h2', titulo));

    if (!filas || !filas.length) {
        destino.append(el('p', 'Sin registros disponibles.'));
        return;
    }

    const table = el('table');
    const encabezado = el('tr');
    const columnas = Object.keys(filas[0]);

    columnas.forEach(columna => {
        encabezado.append(el('th', columna.replaceAll('_', ' ')));
    });

    table.append(encabezado);

    filas.forEach(registro => {
        const fila = el('tr');
        columnas.forEach(columna => {
            fila.append(el('td', registro[columna] ?? '—'));
        });
        table.append(fila);
    });

    destino.append(table);
}

async function ver(id) {
    const datos = await api('/api/estatus/' + id);
    detalle.replaceChildren();

    tabla(detalle, 'Información del alumno', [datos.alumno]);

    if (window.rolActual !== 'servicio_social') {
        tabla(detalle, 'Historial de evaluaciones', datos.evaluaciones);
        tabla(detalle, 'Regularizaciones pendientes', datos.pendientes);
    }

    if (window.rolActual !== 'docente') {
        tabla(detalle, 'Registros de servicio social', datos.servicio);

        const requeridas = Number(datos.alumno.horas_servicio_requeridas);
        const acumuladas = Number(datos.horas);
        const porcentaje = requeridas > 0
            ? Math.min(100, (acumuladas / requeridas) * 100)
            : 100;

        detalle.append(el('h2', 'Avance de servicio social'));
        detalle.append(el('p', 'Horas requeridas: ' + requeridas));
        detalle.append(el('p', 'Horas validadas: ' + acumuladas));
        detalle.append(el('p', 'Horas faltantes: ' + datos.faltantes));

        const progreso = el('progress');
        progreso.max = 100;
        progreso.value = porcentaje;
        progreso.style.width = '100%';
        progreso.style.height = '25px';
        detalle.append(progreso);

        detalle.append(el('p', 'Avance: ' + porcentaje.toFixed(1) + '%'));
        detalle.append(
            el('p', datos.faltantes === 0 ? 'Servicio social completado' : 'Servicio social pendiente')
        );
    }
}

function formulario(panel, titulo, url, campos, esArchivo = false) {
    const form = el('form');
    form.append(el('h2', titulo));

    for (const [nombre, etiqueta, tipo, opciones] of campos) {
        const label = el('label', etiqueta);
        const input = el(tipo === 'select' ? 'select' : 'input');
        input.name = nombre;

        if (tipo === 'select') {
            for (const [valor, textoOpcion] of opciones) {
                const option = el('option', textoOpcion);
                option.value = valor;
                input.append(option);
            }
        } else {
            input.type = tipo || 'text';
            if (tipo === 'number') {
                input.min = 0;
                input.step = 1;
            }
            if (nombre === 'calificacion') {
                input.min = 0;
                input.max = 100;
                input.step = 0.01;
            }
            if (nombre === 'semestre') {
                input.min = 1;
                input.max = 20;
            }
            if (nombre === 'horas_servicio_requeridas') {
                input.value = 480;
            }
            if (nombre === 'horas_acumuladas') {
                input.value = 0;
            }
            if (tipo === 'file') {
                input.accept = '.pdf,.csv,.xlsx';
            }
        }

        input.required = !['calificacion', 'id_servicio', 'id_alumno'].includes(nombre);
        if (url === '/api/codigos' && nombre === 'id_alumno') {
            input.required = false;
        }
        if (url === '/api/archivos' && nombre === 'id_alumno') {
            input.required = false;
        }

        label.append(input);
        form.append(label);
    }

    const boton = el('button', 'Guardar');
    boton.type = 'submit';
    form.append(boton);

    form.addEventListener('submit', async evento => {
        evento.preventDefault();
        boton.disabled = true;

        try {
            const payload = esArchivo
                ? new FormData(form)
                : Object.fromEntries(new FormData(form));

            if (url === '/api/codigos' && payload.tipo_usuario === 'alumno' && !payload.id_alumno) {
                throw new Error('Selecciona el alumno que utilizará la cuenta.');
            }

            const respuesta = await api(url, payload);

            if (respuesta.codigo) {
                aviso('Código de registro de un solo uso: ' + respuesta.codigo, 'ok');
            } else {
                aviso(respuesta.mensaje || 'Registro guardado correctamente.', 'ok');
            }

            if (typeof cargarArchivos === 'function') {
                await cargarArchivos();
            }
        } catch (error) {
            aviso(error.message, 'error');
        } finally {
            boton.disabled = false;
        }
    });

    panel.append(form);
}

async function cargarArchivos() {
    const destino = document.getElementById('archivos-lista');
    if (!destino) return;

    const archivos = await api('/api/archivos');
    destino.replaceChildren();
    destino.append(el('h2', 'Documentos adjuntos (PDF / CSV / XLSX)'));

    if (!archivos.length) {
        destino.append(el('p', 'Sin archivos registrados.'));
        return;
    }

    archivos.forEach(item => {
        const enlace = el('a', `Descargar: ${item.nombre_original} (${item.mime_type})`);
        enlace.href = `/api/archivos/${item.id_archivo}/descargar`;
        enlace.style.display = 'block';
        enlace.style.marginBottom = '8px';
        destino.append(enlace);
    });
}

async function configurarBuscador(usuario) {
    const consulta = document.getElementById('consulta');
    const resultados = document.getElementById('resultados');
    let version = 0;

    async function buscar() {
        const actual = ++version;
        try {
            const texto = consulta.value.trim();
            const alumnos = await api('/api/alumnos?q=' + encodeURIComponent(texto));
            if (actual !== version) return;

            resultados.replaceChildren();

            if (!alumnos.length) {
                resultados.append(el('p', 'No se encontraron alumnos.'));
                return;
            }

            alumnos.forEach(alumno => {
                const boton = el('button', `${alumno.matricula} — ${alumno.nombre_completo}`);
                boton.type = 'button';
                boton.addEventListener('click', () => {
                    ver(alumno.id_alumno).catch(error => aviso(error.message, 'error'));
                });
                resultados.append(boton);
            });
        } catch (error) {
            if (actual === version) {
                aviso(error.message, 'error');
            }
        }
    }

    // Búsqueda en tiempo real con keyup y input
    consulta.addEventListener('keyup', buscar);
    consulta.addEventListener('input', buscar);

    await buscar();
    await cargarArchivos();

    if (usuario.tipo_usuario === 'admin') {
        const reportes = await api('/api/reportes');
        const destino = document.getElementById('reportes');
        destino.replaceChildren();

        tabla(destino, 'Alumnos con regularización pendiente', reportes.regularizacion);
        tabla(destino, 'Alumnos con servicio social incompleto', reportes.servicio);
        tabla(destino, 'Vista consolidada de estatus (SQL VIEW)', reportes.vista);
        tabla(destino, 'Indicadores agregados y subconsulta', reportes.indicadores);
    }
}

async function iniciarPanel(usuario) {
    window.rolActual = usuario.tipo_usuario;

    if (usuario.tipo_usuario === 'alumno') {
        const consulta = document.getElementById('consulta');
        if (consulta) {
            consulta.hidden = true;
            const etiqueta = document.querySelector('label[for="consulta"]');
            if (etiqueta) etiqueta.hidden = true;
        }

        if (usuario.id_alumno) {
            await ver(usuario.id_alumno);
        } else {
            aviso('Tu cuenta todavía no está vinculada a un alumno.', 'error');
        }
        await cargarArchivos();
        return;
    }

    const buscador = document.getElementById('consulta');
    if (buscador) {
        await configurarBuscador(usuario);
        return;
    }

    const panel = document.getElementById('panel');
    if (!panel) return;
    panel.replaceChildren();

    const catalogos = await api('/api/catalogos');

    function seleccionar(nombre, etiqueta, filas, clave, textoFn) {
        return [
            nombre,
            etiqueta,
            'select',
            filas.map(fila => [fila[clave], textoFn(fila)])
        ];
    }

    const alumnos = seleccionar(
        'id_alumno',
        'Seleccionar alumno',
        catalogos.alumnos,
        'id_alumno',
        alumno => `${alumno.matricula} - ${alumno.nombre_completo}`
    );

    const grupos = seleccionar(
        'id_grupo',
        'Seleccionar grupo',
        catalogos.grupos,
        'id_grupo',
        grupo => {
            const materia = catalogos.materias.find(m => m.id_materia === grupo.id_materia);
            const periodo = catalogos.periodos.find(p => p.id_periodo === grupo.id_periodo);
            return `${grupo.nombre} / ${materia?.nombre_materia || ''} / ${periodo?.nombre || ''}`;
        }
    );

    function crearFormulario(titulo, ruta, campos, esArchivo = false) {
        formulario(panel, titulo, '/api/' + ruta, campos, esArchivo);
    }

    if (usuario.tipo_usuario === 'admin') {
        crearFormulario('Registrar alumno', 'alumnos', [
            ['matricula', 'Matrícula'],
            ['nombre_completo', 'Nombre completo'],
            ['carrera', 'Carrera'],
            ['semestre', 'Semestre', 'number'],
            ['horas_servicio_requeridas', 'Horas de servicio social requeridas', 'number']
        ]);

        crearFormulario('Registrar materia', 'materias', [
            ['clave_materia', 'Clave de la materia'],
            ['nombre_materia', 'Nombre de la materia'],
            ['creditos', 'Créditos', 'number']
        ]);

        crearFormulario('Registrar periodo escolar', 'periodos', [
            ['nombre', 'Periodo (Ejemplo: 2026-2)']
        ]);

        crearFormulario('Crear grupo', 'grupos', [
            ['nombre', 'Nombre del grupo'],
            seleccionar('id_materia', 'Materia', catalogos.materias, 'id_materia', m => m.nombre_materia),
            seleccionar('id_periodo', 'Periodo escolar', catalogos.periodos, 'id_periodo', p => p.nombre),
            seleccionar('docente_id', 'Docente responsable', catalogos.docentes, 'id', d => d.nombre_usuario)
        ]);

        crearFormulario('Inscribir alumno a un grupo', 'inscripciones', [alumnos, grupos]);

        crearFormulario('Generar código de registro', 'codigos', [
            ['tipo_usuario', 'Tipo de usuario', 'select', [
                ['docente', 'Docente'],
                ['servicio_social', 'Responsable de servicio social'],
                ['alumno', 'Alumno']
            ]],
            ['id_alumno', 'Alumno (solo para cuentas de alumno)', 'select', [['', 'No aplica'], ...alumnos[3]]]
        ]);
    }

    if (usuario.tipo_usuario === 'admin' || usuario.tipo_usuario === 'docente') {
        crearFormulario('Registrar o actualizar evaluación', 'evaluaciones', [
            alumnos,
            grupos,
            ['tipo_examen', 'Tipo de examen', 'select', [
                ['ordinario', 'Examen ordinario'],
                ['regularizacion', 'Examen de regularización']
            ]],
            ['fecha_aplicacion', 'Fecha de aplicación', 'date'],
            ['calificacion', 'Calificación (vacío si está pendiente)', 'number']
        ]);
    }

    if (usuario.tipo_usuario === 'admin' || usuario.tipo_usuario === 'servicio_social') {
        crearFormulario('Registrar o actualizar servicio social', 'servicio', [
            ['id_servicio', 'ID del servicio (vacío para nuevo registro)', 'number'],
            alumnos,
            ['institucion', 'Institución donde realiza el servicio'],
            ['fecha_inicio', 'Fecha de inicio', 'date'],
            ['horas_acumuladas', 'Horas acumuladas', 'number'],
            ['estado_servicio', 'Estado del registro', 'select', [
                ['pendiente', 'Pendiente de validación'],
                ['validado', 'Validado']
            ]]
        ]);
    }

    if (usuario.tipo_usuario === 'admin' || usuario.tipo_usuario === 'servicio_social') {
        crearFormulario('Subir documento (PDF, CSV o XLSX)', 'archivos', [
            ['id_alumno', 'Alumno asociado (opcional)', 'select', [['', 'General / Sin alumno'], ...alumnos[3]]],
            ['archivo', 'Seleccionar archivo', 'file']
        ], true);
    }

    const archivosBox = el('div');
    archivosBox.id = 'archivos-lista';
    panel.append(archivosBox);
    await cargarArchivos();
}