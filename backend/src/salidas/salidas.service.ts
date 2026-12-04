import { Injectable, NotFoundException, ForbiddenException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSalidaDto } from './dto/create-salida.dto';
import { UpdateSalidaDto } from './dto/update-salida.dto';
import { ApproveSalidaDto, RejectSalidaDto, BulkApproveSalidaDto, BulkRejectSalidaDto } from './dto/aprove-salida.dto';
import { users } from '@prisma/client';
import { SalidasPdfReport } from './reports/salidas-pdf.report';
import { SalidasExcelReport } from './reports/salidas-excel.report';
import { NotificationsService } from '../notifications/notifications.service';
import { SetSeguimientoDto } from './dto/set-seguimiento.dto';
import { SetSeguimientoIvcDto } from './dto/set-seguimiento-ivc.dto';
import { SetSeguimientoArticulacionIvDto } from './dto/set-seguimiento-articulacion-iv.dto';
import { SetSeguimientoAcompanamientoDto } from './dto/set-seguimiento-acompanamiento.dto';
import { AcompanamientoCertificateReport } from './reports/acompanamiento-certificate.report';
import { parseDateLocal } from '../common/utils/date.util';
import { UserContextService } from '../common/services/user-context.service';

@Injectable()
export class SalidasService {
    constructor(
        private prisma: PrismaService,
        private pdfReport: SalidasPdfReport,
        private excelReport: SalidasExcelReport,
        private notifications: NotificationsService,
        private acompanamientoCertificate: AcompanamientoCertificateReport,
        private userContext: UserContextService,
    ) { }

    // Excluye "archivo_manual" (Bytes) de las consultas de listado/detalle para no
    // transferir el PDF completo en cada carga; solo se expone el nombre del archivo.
    private readonly seguimientoAcompanamientoSelect = {
        id: true,
        salida_id: true,
        se_programo: true,
        se_realizo: true,
        motivo_no_realizacion: true,
        nombre_reunion: true,
        fecha_reunion: true,
        hora_inicial: true,
        hora_final: true,
        acta_numero: true,
        institucion: true,
        municipio: true,
        lugar: true,
        material_entregado: true,
        asistentes: true,
        orden_del_dia: true,
        desarrollo: true,
        conclusiones: true,
        compromisos: true,
        proxima_lugar: true,
        proxima_fecha: true,
        proxima_hora: true,
        archivo_manual_nombre: true,
        created_at: true,
        updated_at: true,
    };

    private readonly seguimientoCapacitacionSelect = {
        id: true,
        salida_id: true,
        se_realizo: true,
        motivo_no_realizacion: true,
        num_instituciones_asistieron: true,
        num_total_asistentes: true,
        evaluacion_satisfaccion: true,
        observaciones: true,
        archivo_manual_nombre: true,
        created_at: true,
        update_at: true,
    };

    private readonly seguimientoIvcSelect = {
        id: true,
        salida_id: true,
        se_realizo: true,
        motivo_no_realizacion: true,
        num_autocomisorio: true,
        fecha_autocomisorio: true,
        observaciones: true,
        archivo_manual_nombre: true,
        created_at: true,
        updated_at: true,
    };

    private readonly seguimientoArticulacionIvSelect = {
        id: true,
        salida_id: true,
        se_realizo_vsp: true,
        motivo_no_realizacion: true,
        observaciones: true,
        archivo_manual_nombre: true,
        created_at: true,
        updated_at: true,
    };

    /** Municipios convocados son obligatorios y no pueden ir solos: debe haber IPS, entidad territorial, EAPB, organización o IDSN. */
    static assertMunicipiosYActores(a: { municipios?: unknown[]; ips?: unknown[]; entidades?: unknown[]; eapb?: unknown[]; organizaciones?: unknown[]; idsn?: unknown[] }) {
        if (!a.municipios?.length)
            throw new BadRequestException('Debe seleccionar al menos un municipio convocado');
        const total = (a.ips?.length ?? 0) + (a.entidades?.length ?? 0) + (a.eapb?.length ?? 0) + (a.organizaciones?.length ?? 0) + (a.idsn?.length ?? 0);
        if (total === 0)
            throw new BadRequestException('Debe seleccionar al menos un actor (IPS, Entidad Territorial, EAPB, Organización o IDSN) además de los municipios convocados');
    }

    /** Las programaciones se hacen un mes antes: las fechas deben caer en el mes siguiente a `referencia`. */
    static assertMesSiguiente(referencia: Date, ...fechas: (string | undefined)[]) {
        const next = new Date(referencia.getFullYear(), referencia.getMonth() + 1, 1);
        SalidasService.assertMes(next.getFullYear(), next.getMonth(), ...fechas);
    }

    /** Las fechas deben caer dentro del mes `monthIdx` (0-11) del año `y`. */
    static assertMes(y: number, monthIdx: number, ...fechas: (string | undefined)[]) {
        const m = monthIdx;
        const firstDay = `${y}-${String(m + 1).padStart(2, '0')}-01`;
        const lastDay = `${y}-${String(m + 1).padStart(2, '0')}-${String(new Date(y, m + 1, 0).getDate()).padStart(2, '0')}`;
        const MONTHS_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
        for (const fecha of fechas) {
            if (fecha === undefined) continue;
            const dia = fecha.slice(0, 10);
            if (dia < firstDay || dia > lastDay)
                throw new BadRequestException(`Las programaciones solo pueden solicitarse para ${MONTHS_ES[m]} de ${y}`);
        }
    }

    private async checkConflicts(
        start: Date, end: Date, jornada: string,
        municipios: string[] = [],
        ips_actores: { ips_id: string; actor_id?: string | null }[] = [],
        entidades: string[] = [],
        eapb_actores: { eapb_id: string; actor_id?: string | null }[] = [],
        organizaciones: string[] = [], idsn: string[] = [],
        excludeId?: string
    ) {
        const jornadaFilter = jornada === 'Completa'
            ? {}
            : { OR: [{ jornada: 'Completa' }, { jornada: jornada }] };

        // El municipio no determina conflicto por sí solo: distintos actores pueden
        // coincidir en el mismo municipio y fecha sin generar cruce de agenda. Un
        // conflicto real requiere que se comparta un actor (IPS/EAPB/entidad/
        // organización/IDSN) Y al menos un municipio entre ambas programaciones:
        // el mismo actor en municipios distintos (p. ej. Ipiales y Providencia)
        // no es un cruce.
        const resourceOr: any[] = [
            ...ips_actores.map(item => ({
                salida_ips: { some: { ips_id: item.ips_id, actor_id: item.actor_id ?? null } }
            })),
            ...(entidades.length > 0 ? [{ entidades: { some: { id: { in: entidades } } } }] : []),
            ...eapb_actores.map(item => ({
                salida_eapb: { some: { eapb_id: item.eapb_id, actor_id: item.actor_id ?? null } }
            })),
            ...(organizaciones.length > 0 ? [{ organizaciones: { some: { id: { in: organizaciones } } } }] : []),
            ...(idsn.length > 0 ? [{ idsn: { some: { id: { in: idsn } } } }] : []),
        ];

        if (resourceOr.length === 0) return;

        const whereClause: any = {
            AND: [
                { fecha_inicio: { lte: end }, fecha_final: { gte: start } },
                { estado: { in: ['aprobada', 'pendiente'] } },
                jornadaFilter,
                { OR: resourceOr },
                ...(municipios.length > 0 ? [{ municipios: { some: { id: { in: municipios } } } }] : []),
            ]
        };

        if (excludeId) whereClause.AND.push({ id: { not: excludeId } });

        const conflicts = await this.prisma.salidas.findMany({
            where: whereClause,
            include: {
                solicitante: true, areas: true,
                salida_ips: { include: { ips: true, actor: true } }, entidades: true,
                salida_eapb: { include: { eapb: true, actor: true } },
                organizaciones: true, idsn: true
            }
        });

        if (conflicts.length > 0) {
            // Solo se listan los actores que realmente coinciden con la solicitud
            // entrante, no todos los registrados en la programación en conflicto.
            const ipsActorKeys = new Set(ips_actores.map(item => `${item.ips_id}::${item.actor_id ?? ''}`));
            const eapbActorKeys = new Set(eapb_actores.map(item => `${item.eapb_id}::${item.actor_id ?? ''}`));
            const entidadesSet = new Set(entidades);
            const organizacionesSet = new Set(organizaciones);
            const idsnSet = new Set(idsn);

            throw new ConflictException({
                message: `Se encontraron ${conflicts.length} actividad(es) en conflicto`,
                conflicts: conflicts.map(c => ({
                    id: c.id, codigo: c.codigo, tipo_salida: c.tipo_salida, tema: c.tema,
                    fecha_inicio: c.fecha_inicio, fecha_final: c.fecha_final, jornada: c.jornada,
                    area: c.areas.name,
                    solicitante: `${c.solicitante.names} ${c.solicitante.last_name}`,
                    ips: c.salida_ips
                        .filter((m: any) => ipsActorKeys.has(`${m.ips_id}::${m.actor_id ?? ''}`))
                        .map((m: any) => m.ips.type + (m.actor ? ' - ' + m.actor.name : '')),
                    entidades: c.entidades.filter(m => entidadesSet.has(m.id)).map(m => m.name),
                    eapb: c.salida_eapb
                        .filter((m: any) => eapbActorKeys.has(`${m.eapb_id}::${m.actor_id ?? ''}`))
                        .map((m: any) => m.eapb.name),
                    organizaciones: c.organizaciones.filter(m => organizacionesSet.has(m.id)).map(m => m.name),
                    idsn: c.idsn.filter(m => idsnSet.has(m.id)).map(m => m.name),
                }))
            });
        }
    }

    async create(createSalidaDto: CreateSalidaDto, user: users) {
        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        const isSuperadmin = userType?.name === 'superadmin';

        // Superadmin y admin de subdirección pueden programar para cualquier fecha (pasada o futura).
        const sinRestriccionFecha = isSuperadmin || userType?.name === 'admin_subdireccion';
        if (!sinRestriccionFecha) SalidasService.assertMesSiguiente(new Date(), createSalidaDto.fecha_inicio, createSalidaDto.fecha_final);

        const targetAreaId = await this.userContext.resolveTargetAreaId(createSalidaDto.area_id, createSalidaDto.solicitante_id, user);
        if (!targetAreaId) throw new BadRequestException('No se ha especificado o no tiene un área asignada');

        const userArea = await this.prisma.areas.findUnique({ where: { id: targetAreaId }, select: { name: true } });
        if (!userArea) throw new BadRequestException('El área especificada no es válida');

        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
        const pattern = `${dateStr}-${userArea.name.substring(0, 3).toUpperCase()}`;
        // Se usa el mayor consecutivo existente (no el conteo) para no repetir códigos si se eliminó una salida
        const existentes = await this.prisma.salidas.findMany({ where: { codigo: { startsWith: pattern } }, select: { codigo: true } });
        const maxConsecutivo = existentes.reduce((max, s) => Math.max(max, parseInt(s.codigo.slice(pattern.length), 10) || 0), 0);
        const newCodigo = `${pattern}${String(maxConsecutivo + 1).padStart(2, '0')}`;

        if (await this.prisma.salidas.findUnique({ where: { codigo: newCodigo } }))
            throw new ConflictException('Error generando código único, intente nuevamente');

        SalidasService.assertMunicipiosYActores({
            municipios: createSalidaDto.municipios_ids, ips: createSalidaDto.ips_actores, entidades: createSalidaDto.entidades_ids, eapb: createSalidaDto.eapb_actores,
            organizaciones: createSalidaDto.organizaciones_ids, idsn: createSalidaDto.idsn_ids
        });

        if (!isSuperadmin) {
            await this.checkConflicts(
                parseDateLocal(createSalidaDto.fecha_inicio), parseDateLocal(createSalidaDto.fecha_final),
                createSalidaDto.jornada, createSalidaDto.municipios_ids,
                createSalidaDto.ips_actores || [],
                createSalidaDto.entidades_ids,
                createSalidaDto.eapb_actores || [],
                createSalidaDto.organizaciones_ids, createSalidaDto.idsn_ids
            );
        }

        let municipiosConvocadosStr: string | undefined;
        if (createSalidaDto.municipios_ids?.length) {
            const munis = await this.prisma.municipios.findMany({ where: { id: { in: createSalidaDto.municipios_ids } }, select: { name: true } });
            municipiosConvocadosStr = munis.map(m => m.name).join(', ');
        }

        const area = await this.prisma.areas.findUnique({ where: { id: targetAreaId }, select: { subdireccion_id: true } });
        const salida = await this.prisma.salidas.create({
            data: {
                codigo: newCodigo, tipo_salida: createSalidaDto.tipo_salida, subtipo_salida: createSalidaDto.subtipo_salida,
                tema: createSalidaDto.tema, descripcion: createSalidaDto.descripcion,
                fecha_inicio: parseDateLocal(createSalidaDto.fecha_inicio),
                fecha_final: parseDateLocal(createSalidaDto.fecha_final),
                jornada: createSalidaDto.jornada, estado: 'pendiente',
                solicitante_id: createSalidaDto.solicitante_id || user.id, area_id: targetAreaId,
                transporte_medio: createSalidaDto.transporte_medio, transporte_responsables: createSalidaDto.transporte_responsables,
                instituciones_convocadas: createSalidaDto.instituciones_convocadas,
                municipios_convocados: municipiosConvocadosStr, lugar_evento_id: createSalidaDto.lugar_evento_id,
                municipios: { connect: createSalidaDto.municipios_ids?.map(id => ({ id })) || [] },
                salida_ips: { create: createSalidaDto.ips_actores?.map(item => ({ ips_id: item.ips_id, actor_id: item.actor_id || null })) || [] },
                entidades: { connect: createSalidaDto.entidades_ids?.map(id => ({ id })) || [] },
                salida_eapb: { create: createSalidaDto.eapb_actores?.map(item => ({ eapb_id: item.eapb_id, actor_id: item.actor_id || null })) || [] },
                organizaciones: { connect: createSalidaDto.organizaciones_ids?.map(id => ({ id })) || [] },
                idsn: { connect: createSalidaDto.idsn_ids?.map(id => ({ id })) || [] }
            },
            include: {
                municipios: true, salida_ips: { include: { ips: true, actor: true } }, entidades: true,
                salida_eapb: { include: { eapb: true, actor: true } },
                organizaciones: true, idsn: true,
                solicitante: { select: { id: true, names: true, email: true } },
                areas: { select: { id: true, name: true } }
            }
        });

        if (area?.subdireccion_id) {
            const adminIds = await this.notifications.findAdminsBySubdireccion(area.subdireccion_id);
            const solicitanteId = createSalidaDto.solicitante_id || user.id;
            const targets = adminIds.filter(id => id !== solicitanteId);
            if (targets.length > 0) {
                await this.notifications.createForMany(targets, 'salida_pendiente',
                    'Nueva Solicitud de Programación',
                    `${salida.solicitante.names} solicitó la programación ${newCodigo}: "${createSalidaDto.tema.substring(0, 60)}"`,
                    '/gestionar-salida');
            }
        }
        return salida;
    }

    async findAll(user: users, viewAll: boolean = false) {
        const include = {
            municipios: true, salida_ips: { include: { ips: true, actor: true } }, entidades: true,
            salida_eapb: { include: { eapb: true, actor: true } },
            organizaciones: true, idsn: true,
            solicitante: { select: { id: true, names: true, email: true } },
            aprobador: { select: { id: true, names: true, email: true } },
            areas: { select: { id: true, name: true, subdireccion_id: true, subdirecciones: { select: { id: true, name: true } } } },
            areas_participantes: { select: { id: true, name: true, subdireccion_id: true, subdirecciones: { select: { id: true, name: true } } } },
            lugar_evento: true,
            seguimiento_capacitacion: { select: this.seguimientoCapacitacionSelect },
            seguimiento_ivc: { select: this.seguimientoIvcSelect },
            seguimiento_articulacion_iv: { select: this.seguimientoArticulacionIvSelect },
            seguimiento_acompanamiento: { select: this.seguimientoAcompanamientoSelect },
        };

        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        if (!userType) throw new ForbiddenException('Tipo no encontrado');

        let where: any = { es_unidad_analisis: false };
        const effectiveViewAll = viewAll;
        if (!effectiveViewAll) {
            if (userType.name === 'admin_subdireccion') {
                const subdireccionId = await this.userContext.getUserSubdireccionId(user);
                if (!subdireccionId) throw new ForbiddenException('Área no encontrada');
                where.OR = [
                    { areas: { subdireccion_id: subdireccionId } },
                    { areas_participantes: { some: { subdireccion_id: subdireccionId } } }
                ];
            } else if (userType.name !== 'superadmin') {
                // lider y usuario: ven todo lo de su misma área (propias, de otros del área o donde su área participa)
                where.OR = user.area_id
                    ? [{ solicitante_id: user.id }, { area_id: user.area_id }, { areas_participantes: { some: { id: user.area_id } } }]
                    : [{ solicitante_id: user.id }];
            }
        }

        return this.prisma.salidas.findMany({ where, include, orderBy: { fecha_inicio: 'desc' } });
    }

    async findOne(id: string, user: users) {
        const salida = await this.prisma.salidas.findUnique({
            where: { id },
            include: {
                municipios: true, salida_ips: { include: { ips: true, actor: true } }, entidades: true,
                salida_eapb: { include: { eapb: true, actor: true } },
                organizaciones: true, idsn: true,
                lugar_evento: { select: { id: true, name: true } },
                solicitante: { select: { id: true, names: true, email: true } },
                aprobador: { select: { id: true, names: true, email: true } },
                areas: { select: { id: true, name: true, subdireccion_id: true, subdirecciones: { select: { id: true, name: true } } } },
                areas_participantes: { select: { id: true, name: true, subdireccion_id: true, subdirecciones: { select: { id: true, name: true } } } },
                seguimiento_capacitacion: { select: this.seguimientoCapacitacionSelect },
                seguimiento_ivc: { select: this.seguimientoIvcSelect },
                seguimiento_articulacion_iv: { select: this.seguimientoArticulacionIvSelect },
                seguimiento_acompanamiento: { select: this.seguimientoAcompanamientoSelect },
            }
        });

        if (!salida) throw new NotFoundException(`Salida ${id} no encontrada`);

        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });

        if (userType?.name === 'admin_subdireccion') {
            const subdireccionId = await this.userContext.getUserSubdireccionId(user);
            const isOwnerSubdir = subdireccionId && salida.areas.subdireccion_id === subdireccionId;
            const isParticipantSubdir = subdireccionId && (salida as any).areas_participantes?.some((ap: any) => ap.subdireccion_id === subdireccionId);
            if (!isOwnerSubdir && !isParticipantSubdir)
                throw new ForbiddenException('No tienes permiso');
        } else if (userType?.name !== 'superadmin' && salida.solicitante_id !== user.id) {
            const sameArea = !!user.area_id && (salida.area_id === user.area_id
                || (salida as any).areas_participantes?.some((ap: any) => ap.id === user.area_id));
            if (!sameArea) throw new ForbiddenException('No tienes permiso');
        }

        return salida;
    }

    async update(id: string, updateSalidaDto: UpdateSalidaDto, user: users) {
        const salida = await this.findOne(id, user);
        if (salida.estado !== 'pendiente') throw new BadRequestException('Solo pendientes se pueden editar');

        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        if (salida.solicitante_id !== user.id && userType?.name !== 'superadmin')
            throw new ForbiddenException('Solo el creador puede editar');

        // Al editar solo se permiten fechas dentro del mes en que ya está programada.
        if (!['superadmin', 'admin_subdireccion'].includes(userType?.name ?? '') && (updateSalidaDto.fecha_inicio || updateSalidaDto.fecha_final)) {
            const mesProgramado = new Date(salida.fecha_inicio);
            SalidasService.assertMes(mesProgramado.getFullYear(), mesProgramado.getMonth(), updateSalidaDto.fecha_inicio, updateSalidaDto.fecha_final);
        }

        SalidasService.assertMunicipiosYActores({
            municipios: updateSalidaDto.municipios_ids ?? salida.municipios, ips: updateSalidaDto.ips_actores ?? (salida as any).salida_ips,
            entidades: updateSalidaDto.entidades_ids ?? salida.entidades,
            eapb: updateSalidaDto.eapb_actores ?? salida.salida_eapb,
            organizaciones: updateSalidaDto.organizaciones_ids ?? salida.organizaciones,
            idsn: updateSalidaDto.idsn_ids ?? salida.idsn
        });

        if (updateSalidaDto.fecha_inicio || updateSalidaDto.municipios_ids) {
            await this.checkConflicts(
                updateSalidaDto.fecha_inicio ? parseDateLocal(updateSalidaDto.fecha_inicio) : salida.fecha_inicio,
                updateSalidaDto.fecha_final ? parseDateLocal(updateSalidaDto.fecha_final) : salida.fecha_final,
                updateSalidaDto.jornada || salida.jornada,
                updateSalidaDto.municipios_ids || salida.municipios.map(m => m.id),
                updateSalidaDto.ips_actores || (salida as any).salida_ips.map((m: any) => ({ ips_id: m.ips_id, actor_id: m.actor_id })),
                updateSalidaDto.entidades_ids || salida.entidades.map(m => m.id),
                updateSalidaDto.eapb_actores || salida.salida_eapb.map(m => ({ eapb_id: m.eapb_id, actor_id: (m as any).actor_id })),
                updateSalidaDto.organizaciones_ids || salida.organizaciones.map(m => m.id),
                updateSalidaDto.idsn_ids || salida.idsn.map(m => m.id),
                id
            );
        }

        let municipiosConvocadosStr: string | undefined;
        if (updateSalidaDto.municipios_ids?.length) {
            const munis = await this.prisma.municipios.findMany({ where: { id: { in: updateSalidaDto.municipios_ids } }, select: { name: true } });
            municipiosConvocadosStr = munis.map(m => m.name).join(', ');
        }

        return this.prisma.salidas.update({
            where: { id },
            data: {
                tipo_salida: updateSalidaDto.tipo_salida, subtipo_salida: updateSalidaDto.subtipo_salida,
                tema: updateSalidaDto.tema, descripcion: updateSalidaDto.descripcion,
                fecha_inicio: updateSalidaDto.fecha_inicio ? parseDateLocal(updateSalidaDto.fecha_inicio) : undefined,
                fecha_final: updateSalidaDto.fecha_final ? parseDateLocal(updateSalidaDto.fecha_final) : undefined,
                jornada: updateSalidaDto.jornada, transporte_medio: updateSalidaDto.transporte_medio,
                transporte_responsables: updateSalidaDto.transporte_responsables,
                instituciones_convocadas: updateSalidaDto.instituciones_convocadas,
                municipios_convocados: municipiosConvocadosStr, lugar_evento_id: updateSalidaDto.lugar_evento_id,
                municipios: updateSalidaDto.municipios_ids ? { set: updateSalidaDto.municipios_ids.map(id => ({ id })) } : undefined,
                salida_ips: updateSalidaDto.ips_actores !== undefined ? {
                    deleteMany: {},
                    create: updateSalidaDto.ips_actores.map(item => ({ ips_id: item.ips_id, actor_id: item.actor_id || null }))
                } : undefined,
                entidades: updateSalidaDto.entidades_ids ? { set: updateSalidaDto.entidades_ids.map(id => ({ id })) } : undefined,
                salida_eapb: updateSalidaDto.eapb_actores !== undefined ? {
                    deleteMany: {},
                    create: updateSalidaDto.eapb_actores.map(item => ({ eapb_id: item.eapb_id, actor_id: item.actor_id || null }))
                } : undefined,
                organizaciones: updateSalidaDto.organizaciones_ids ? { set: updateSalidaDto.organizaciones_ids.map(id => ({ id })) } : undefined,
                idsn: updateSalidaDto.idsn_ids ? { set: updateSalidaDto.idsn_ids.map(id => ({ id })) } : undefined,
            },
            include: { municipios: true, salida_ips: { include: { ips: true, actor: true } }, entidades: true, salida_eapb: { include: { eapb: true, actor: true } }, organizaciones: true, idsn: true }
        });
    }

    async remove(id: string, user: users) {
        const salida = await this.findOne(id, user);
        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        if (salida.estado !== 'pendiente' && userType?.name !== 'superadmin')
            throw new BadRequestException('Solo pendientes se pueden eliminar');
        await this.prisma.solicitudes_union.deleteMany({ where: { salida_id: id } });
        return this.prisma.salidas.delete({ where: { id } });
    }

    async approve(id: string, user: users, approveDto: ApproveSalidaDto) {
        const salida = await this.findOne(id, user);
        if (salida.es_unidad_analisis) throw new BadRequestException('No aplica para Unidad de Análisis');
        if (salida.estado !== 'pendiente') throw new BadRequestException('La salida no está pendiente');
        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        if (!['admin_subdireccion', 'superadmin'].includes(userType?.name || '')) throw new ForbiddenException('No autorizado');
        const result = await this.prisma.salidas.update({
            where: { id },
            data: { estado: 'aprobada', fecha_aprobacion: new Date(), aprobador_id: user.id, observaciones: approveDto.observaciones }
        });
        await this.notifications.createForUser(salida.solicitante_id, 'salida_aprobada',
            '✅ Programación Aprobada',
            `Tu programación ${salida.codigo} fue aprobada.${approveDto.observaciones ? ' Observación: ' + approveDto.observaciones : ''}`,
            '/gestionar-salida');
        return result;
    }

    async reject(id: string, user: users, rejectDto: RejectSalidaDto) {
        const salida = await this.findOne(id, user);
        if (salida.es_unidad_analisis) throw new BadRequestException('No aplica para Unidad de Análisis');
        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        const canReject = salida.estado === 'pendiente' || (salida.estado === 'aprobada' && userType?.name === 'superadmin');
        if (!canReject) throw new BadRequestException('No se puede rechazar en el estado actual');
        if (!['admin_subdireccion', 'superadmin'].includes(userType?.name || '')) throw new ForbiddenException('No autorizado');
        const result = await this.prisma.salidas.update({
            where: { id },
            data: { estado: 'rechazada', fecha_aprobacion: new Date(), aprobador_id: user.id, observaciones: rejectDto.motivo }
        });
        await this.notifications.createForUser(salida.solicitante_id, 'salida_rechazada',
            '❌ Programación Rechazada',
            `Tu programación ${salida.codigo} fue rechazada.${rejectDto.motivo ? ' Motivo: ' + rejectDto.motivo : ''}`,
            '/gestionar-salida');
        return result;
    }

    async getCatalogos(user?: users) {
        const [municipios, ips, ipsActores, entidades, eapb, eapbActores, organizaciones, idsn, areas] = await Promise.all([
            this.prisma.municipios.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.ips.findMany({ orderBy: { type: 'asc' } }),
            this.prisma.ips_actores.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.entidades.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.eapb.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.eapb_actores.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.organizaciones.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.idsn.findMany({ orderBy: { name: 'asc' } }),
            this.prisma.areas.findMany({ orderBy: { name: 'asc' }, include: { subdirecciones: { select: { id: true, name: true } } } })
        ]);

        const subdirecciones = await this.prisma.subdirecciones.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } });

        let lideres: { id: string, name: string, area_id?: string }[] | undefined;

        if (user) {
            const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
            const liderRole = await this.prisma.user_types.findUnique({ where: { name: 'lider' } });

            if (liderRole && (userType?.name === 'admin_subdireccion' || userType?.name === 'superadmin')) {
                let lideresWhere: any = { user_type_id: liderRole.id, is_active: true };

                if (userType.name === 'admin_subdireccion') {
                    const subdireccionId = await this.userContext.getUserSubdireccionId(user);
                    if (subdireccionId) lideresWhere.areas = { subdireccion_id: subdireccionId };
                }

                const lideresRaw = await this.prisma.users.findMany({
                    where: lideresWhere, select: { id: true, names: true, last_name: true, area_id: true }
                });
                lideres = lideresRaw.map(l => ({ id: l.id, name: `${l.names} ${l.last_name}`, area_id: l.area_id || undefined }));
            }
        }

        return { municipios, ips, ipsActores, entidades, eapb, eapbActores, organizaciones, idsn, areas, subdirecciones, ...(lideres ? { lideres } : {}) };
    }

    async getEstadisticas(user: users, startDate?: string, endDate?: string, areaId?: string, estado?: string, jornada?: string, subdireccionId?: string, tipo?: string, subtipo?: string) {
        const where: any = { es_unidad_analisis: false };
        if (areaId) where.area_id = areaId;
        if (estado) where.estado = estado;
        if (jornada) where.jornada = jornada;
        if (subdireccionId) where.areas = { subdireccion_id: subdireccionId };
        if (tipo) where.tipo_salida = tipo;
        if (subtipo) where.subtipo_salida = { contains: subtipo };

        if (startDate && endDate) {
            where.fecha_inicio = { gte: new Date(`${startDate}T00:00:00`), lte: new Date(`${endDate}T23:59:59.999`) };
        } else if (startDate) {
            where.fecha_inicio = { gte: new Date(`${startDate}T00:00:00`) };
        } else if (endDate) {
            where.fecha_inicio = { lte: new Date(`${endDate}T23:59:59.999`) };
        }

        const [byEstado, bySolicitante, byArea] = await Promise.all([
            this.prisma.salidas.groupBy({ by: ['estado'], where, _count: { _all: true } }),
            this.prisma.salidas.groupBy({ by: ['solicitante_id'], where, _count: { _all: true }, orderBy: { _count: { solicitante_id: 'desc' } }, take: 10 }),
            this.prisma.salidas.groupBy({ by: ['area_id'], where, _count: { _all: true } }),
        ]);

        const [usersInfo, areaInfo, items] = await Promise.all([
            this.prisma.users.findMany({ where: { id: { in: bySolicitante.map(s => s.solicitante_id) } }, select: { id: true, names: true, last_name: true } }),
            this.prisma.areas.findMany({ where: { id: { in: byArea.map(a => a.area_id) } }, select: { id: true, name: true } }),
            this.prisma.salidas.findMany({
                where,
                include: {
                    municipios: true, salida_ips: { include: { ips: true, actor: true } }, entidades: true,
                    salida_eapb: { include: { eapb: true, actor: true } },
                    organizaciones: true, idsn: true,
                    solicitante: { select: { id: true, names: true, last_name: true, email: true } },
                    aprobador: { select: { id: true, names: true, last_name: true, email: true } },
                    areas: { select: { id: true, name: true, subdireccion_id: true, subdirecciones: { select: { id: true, name: true } } } },
                    areas_participantes: { select: { id: true, name: true, subdireccion_id: true, subdirecciones: { select: { id: true, name: true } } } },
                    lugar_evento: true
                },
                orderBy: { fecha_inicio: 'desc' }
            }),
        ]);

        const porTipo = Object.entries(
            items.reduce((acc: Record<string, number>, item: any) => {
                const key = item.tipo_salida || 'Sin tipo';
                acc[key] = (acc[key] || 0) + 1;
                return acc;
            }, {})
        ).map(([name, count]) => ({ name, count }));

        const porSubtipo = Object.entries(
            items.reduce((acc: Record<string, number>, item: any) => {
                const subtipos = (item.subtipo_salida || '').split(',').map((s: string) => s.trim()).filter(Boolean);
                for (const s of subtipos) {
                    acc[s] = (acc[s] || 0) + 1;
                }
                return acc;
            }, {})
        ).map(([name, count]) => ({ name, count }));

        const porSubdireccion = Object.entries(
            items.reduce((acc: Record<string, number>, item: any) => {
                const key = item.areas?.subdirecciones?.name || 'Sin subdirección';
                acc[key] = (acc[key] || 0) + 1;
                return acc;
            }, {})
        ).map(([name, count]) => ({ name, count }));

        return {
            estados: byEstado.map(e => ({ name: e.estado, count: e._count._all })),
            topSolicitantes: bySolicitante.map(s => {
                const u = usersInfo.find(u => u.id === s.solicitante_id);
                return { name: u ? `${u.names} ${u.last_name}` : 'Desconocido', count: s._count._all };
            }),
            areas: byArea.map(a => {
                const i = areaInfo.find(area => area.id === a.area_id);
                return { name: i ? i.name : 'Desconocido', count: a._count._all };
            }),
            porTipo,
            porSubtipo,
            porSubdireccion,
            total: byEstado.reduce((acc, curr) => acc + curr._count._all, 0),
            items
        };
    }

    // ── PDF Export ────────────────────────────────────────────────────────────

    async exportEstadisticasPdf(user: users, startDate?: string, endDate?: string, areaId?: string, estado?: string, jornada?: string, subdireccionId?: string, tipo?: string, subtipo?: string) {
        const data = await this.getEstadisticas(user, startDate, endDate, areaId, estado, jornada, subdireccionId, tipo, subtipo);
        const area = areaId ? await this.prisma.areas.findUnique({ where: { id: areaId }, select: { name: true } }) : null;

        return this.pdfReport.generate(data, {
            startDate, endDate, areaName: area?.name, estado, jornada,
            authorName: `${user.names} ${user.last_name}`,
        });
    }

    async exportEstadisticasExcel(user: users, startDate?: string, endDate?: string, areaId?: string, estado?: string, jornada?: string, subdireccionId?: string, tipo?: string, subtipo?: string) {
        const data = await this.getEstadisticas(user, startDate, endDate, areaId, estado, jornada, subdireccionId, tipo, subtipo);
        const area = areaId ? await this.prisma.areas.findUnique({ where: { id: areaId }, select: { name: true } }) : null;

        return this.excelReport.generate(data, {
            startDate, endDate, areaName: area?.name, estado, jornada,
            authorName: `${user.names} ${user.last_name}`,
        });
    }

    // ── Bulk Operations ───────────────────────────────────────────────────────

    async bulkApprove(dto: BulkApproveSalidaDto, user: users) {
        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        if (!['admin_subdireccion', 'superadmin'].includes(userType?.name || ''))
            throw new ForbiddenException('No autorizado para aprobar salidas');

        const salidas = await this.prisma.salidas.findMany({ where: { id: { in: dto.ids } }, include: { areas: true } });
        const results: { aprobadas: string[]; errores: { id: string; codigo: string; motivo: string }[] } = { aprobadas: [], errores: [] };
        const validIds: string[] = [];
        const subdireccionId = userType?.name === 'admin_subdireccion' ? await this.userContext.getUserSubdireccionId(user) : null;

        for (const salida of salidas) {
            if (salida.estado !== 'pendiente') { results.errores.push({ id: salida.id, codigo: salida.codigo, motivo: `Estado actual: ${salida.estado}` }); continue; }
            if (userType?.name === 'admin_subdireccion') {
                const userArea = subdireccionId ? { subdireccion_id: subdireccionId } : null;
                if (salida.areas.subdireccion_id !== userArea?.subdireccion_id) { results.errores.push({ id: salida.id, codigo: salida.codigo, motivo: 'No pertenece a su subdirección' }); continue; }
            }
            validIds.push(salida.id);
        }

        dto.ids.filter(id => !salidas.map(s => s.id).includes(id))
            .forEach(id => results.errores.push({ id, codigo: 'N/A', motivo: 'Salida no encontrada' }));

        if (validIds.length > 0) {
            await this.prisma.salidas.updateMany({
                where: { id: { in: validIds } },
                data: { estado: 'aprobada', fecha_aprobacion: new Date(), aprobador_id: user.id, observaciones: dto.observaciones || null }
            });
            results.aprobadas = validIds;
        }

        return results;
    }

    async setSeguimiento(id: string, dto: SetSeguimientoDto, user: users) {
        await this.findOne(id, user);

        return this.prisma.seguimiento_capacitaciones.upsert({
            where: { salida_id: id },

            create: {
                salida_id: id,
                se_realizo: dto.se_realizo,
                motivo_no_realizacion: dto.se_realizo ? null : dto.motivo_no_realizacion,
                num_instituciones_asistieron: dto.num_instituciones_asistieron ?? null,
                num_total_asistentes: dto.num_total_asistentes ?? null,
                evaluacion_satisfaccion: dto.evaluacion_satisfaccion ?? null,
                observaciones: dto.observaciones ?? null,
            },
            update: {
                se_realizo: dto.se_realizo,
                motivo_no_realizacion: dto.se_realizo ? null : dto.motivo_no_realizacion,
                num_instituciones_asistieron: dto.num_instituciones_asistieron ?? null,
                num_total_asistentes: dto.num_total_asistentes ?? null,
                evaluacion_satisfaccion: dto.evaluacion_satisfaccion ?? null,
                observaciones: dto.observaciones ?? null,
            },
            select: this.seguimientoCapacitacionSelect,
        })
    }

    async uploadActaCapacitacion(id: string, file: Express.Multer.File | undefined, seRealizo: boolean, motivoNoRealizacion: string | undefined, user: users) {
        if (!file && seRealizo) throw new BadRequestException('No se recibió ningún archivo');
        await this.findOne(id, user);

        const motivo = seRealizo ? null : motivoNoRealizacion;

        // Si no se realizó, el acta es opcional; sin archivo se conserva el que ya exista
        const archivo = file
            ? { archivo_manual: new Uint8Array(file.buffer), archivo_manual_nombre: file.originalname }
            : {};

        return this.prisma.seguimiento_capacitaciones.upsert({
            where: { salida_id: id },
            create: {
                salida_id: id,
                se_realizo: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            update: {
                se_realizo: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            select: this.seguimientoCapacitacionSelect,
        });
    }

    async getActaArchivoCapacitacion(id: string, user: users): Promise<{ buffer: Buffer; nombre: string }> {
        await this.findOne(id, user);
        const seguimiento = await this.prisma.seguimiento_capacitaciones.findUnique({
            where: { salida_id: id },
            select: { archivo_manual: true, archivo_manual_nombre: true },
        });
        if (!seguimiento?.archivo_manual) throw new NotFoundException('No hay un acta escaneada cargada para esta programación');
        return { buffer: Buffer.from(seguimiento.archivo_manual), nombre: seguimiento.archivo_manual_nombre || `acta-${id}.pdf` };
    }

    async setSeguimientoArticulacionIv(id: string, dto: SetSeguimientoArticulacionIvDto, user: users) {
        await this.findOne(id, user);

        return this.prisma.seguimiento_articulacion_iv.upsert({
            where: { salida_id: id },
            create: {
                salida_id: id,
                se_realizo_vsp: dto.se_realizo_vsp,
                motivo_no_realizacion: dto.se_realizo_vsp ? null : dto.motivo_no_realizacion,
                observaciones: dto.observaciones ?? null,
            },
            update: {
                se_realizo_vsp: dto.se_realizo_vsp,
                motivo_no_realizacion: dto.se_realizo_vsp ? null : dto.motivo_no_realizacion,
                observaciones: dto.observaciones ?? null,
            },
            select: this.seguimientoArticulacionIvSelect,
        });
    }

    async uploadActaArticulacionIv(id: string, file: Express.Multer.File | undefined, seRealizo: boolean, motivoNoRealizacion: string | undefined, user: users) {
        if (!file && seRealizo) throw new BadRequestException('No se recibió ningún archivo');
        await this.findOne(id, user);

        const motivo = seRealizo ? null : motivoNoRealizacion;

        // Si no se realizó, el acta es opcional; sin archivo se conserva el que ya exista
        const archivo = file
            ? { archivo_manual: new Uint8Array(file.buffer), archivo_manual_nombre: file.originalname }
            : {};

        return this.prisma.seguimiento_articulacion_iv.upsert({
            where: { salida_id: id },
            create: {
                salida_id: id,
                se_realizo_vsp: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            update: {
                se_realizo_vsp: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            select: this.seguimientoArticulacionIvSelect,
        });
    }

    async getActaArchivoArticulacionIv(id: string, user: users): Promise<{ buffer: Buffer; nombre: string }> {
        await this.findOne(id, user);
        const seguimiento = await this.prisma.seguimiento_articulacion_iv.findUnique({
            where: { salida_id: id },
            select: { archivo_manual: true, archivo_manual_nombre: true },
        });
        if (!seguimiento?.archivo_manual) throw new NotFoundException('No hay un acta escaneada cargada para esta programación');
        return { buffer: Buffer.from(seguimiento.archivo_manual), nombre: seguimiento.archivo_manual_nombre || `acta-${id}.pdf` };
    }

    async setSeguimientoIvc(id: string, dto: SetSeguimientoIvcDto, user: users) {
        await this.findOne(id, user);

        const fechaAutocomisorio = dto.fecha_autocomisorio ? new Date(dto.fecha_autocomisorio) : null;

        return this.prisma.seguimiento_ivc.upsert({
            where: { salida_id: id },
            create: {
                salida_id: id,
                se_realizo: dto.se_realizo,
                motivo_no_realizacion: dto.se_realizo ? null : dto.motivo_no_realizacion,
                num_autocomisorio: dto.num_autocomisorio ?? null,
                fecha_autocomisorio: fechaAutocomisorio,
                observaciones: dto.observaciones ?? null,
            },
            update: {
                se_realizo: dto.se_realizo,
                motivo_no_realizacion: dto.se_realizo ? null : dto.motivo_no_realizacion,
                num_autocomisorio: dto.num_autocomisorio ?? null,
                fecha_autocomisorio: fechaAutocomisorio,
                observaciones: dto.observaciones ?? null,
            },
            select: this.seguimientoIvcSelect,
        });
    }

    async uploadActaIvc(id: string, file: Express.Multer.File | undefined, seRealizo: boolean, motivoNoRealizacion: string | undefined, user: users) {
        if (!file && seRealizo) throw new BadRequestException('No se recibió ningún archivo');
        await this.findOne(id, user);

        const motivo = seRealizo ? null : motivoNoRealizacion;

        // Si no se realizó, el acta es opcional; sin archivo se conserva el que ya exista
        const archivo = file
            ? { archivo_manual: new Uint8Array(file.buffer), archivo_manual_nombre: file.originalname }
            : {};

        return this.prisma.seguimiento_ivc.upsert({
            where: { salida_id: id },
            create: {
                salida_id: id,
                se_realizo: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            update: {
                se_realizo: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            select: this.seguimientoIvcSelect,
        });
    }

    async getActaArchivoIvc(id: string, user: users): Promise<{ buffer: Buffer; nombre: string }> {
        await this.findOne(id, user);
        const seguimiento = await this.prisma.seguimiento_ivc.findUnique({
            where: { salida_id: id },
            select: { archivo_manual: true, archivo_manual_nombre: true },
        });
        if (!seguimiento?.archivo_manual) throw new NotFoundException('No hay un acta escaneada cargada para esta programación');
        return { buffer: Buffer.from(seguimiento.archivo_manual), nombre: seguimiento.archivo_manual_nombre || `acta-${id}.pdf` };
    }

    async setSeguimientoAcompanamiento(id: string, dto: SetSeguimientoAcompanamientoDto, user: users) {
        await this.findOne(id, user);

        const fechaReunion = dto.fecha_reunion ? new Date(dto.fecha_reunion) : null;
        const proximaFecha = dto.proxima_fecha ? new Date(dto.proxima_fecha) : null;

        const data = {
            se_programo: dto.se_programo,
            se_realizo: dto.se_realizo,
            motivo_no_realizacion: dto.se_realizo ? null : dto.motivo_no_realizacion,
            nombre_reunion: dto.nombre_reunion ?? null,
            fecha_reunion: fechaReunion,
            hora_inicial: dto.hora_inicial ?? null,
            hora_final: dto.hora_final ?? null,
            acta_numero: dto.acta_numero ?? null,
            institucion: dto.institucion ?? null,
            municipio: dto.municipio ?? null,
            lugar: dto.lugar ?? null,
            material_entregado: dto.material_entregado ?? null,
            asistentes: dto.asistentes as any,
            orden_del_dia: dto.orden_del_dia as any,
            desarrollo: dto.desarrollo ?? null,
            conclusiones: dto.conclusiones ?? null,
            compromisos: dto.compromisos as any,
            proxima_lugar: dto.proxima_lugar ?? null,
            proxima_fecha: proximaFecha,
            proxima_hora: dto.proxima_hora ?? null,
        };

        return this.prisma.seguimiento_acompanamiento.upsert({
            where: { salida_id: id },
            create: { salida_id: id, ...data },
            update: data,
            select: this.seguimientoAcompanamientoSelect,
        });
    }

    async generateCertificadoAcompanamiento(id: string, user: users): Promise<Buffer> {
        const salida = await this.findOne(id, user);
        return this.acompanamientoCertificate.generate(salida);
    }

    async uploadActaAcompanamiento(id: string, file: Express.Multer.File | undefined, seRealizo: boolean, motivoNoRealizacion: string | undefined, user: users) {
        if (!file && seRealizo) throw new BadRequestException('No se recibió ningún archivo');
        await this.findOne(id, user);

        const motivo = seRealizo ? null : motivoNoRealizacion;

        // Si no se realizó, el acta es opcional; sin archivo se conserva el que ya exista
        const archivo = file
            ? { archivo_manual: new Uint8Array(file.buffer), archivo_manual_nombre: file.originalname }
            : {};

        return this.prisma.seguimiento_acompanamiento.upsert({
            where: { salida_id: id },
            create: {
                salida_id: id,
                se_programo: true,
                se_realizo: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            update: {
                se_realizo: seRealizo,
                motivo_no_realizacion: motivo,
                ...archivo,
            },
            select: this.seguimientoAcompanamientoSelect,
        });
    }

    async getActaArchivoAcompanamiento(id: string, user: users): Promise<{ buffer: Buffer; nombre: string }> {
        await this.findOne(id, user);
        const seguimiento = await this.prisma.seguimiento_acompanamiento.findUnique({
            where: { salida_id: id },
            select: { archivo_manual: true, archivo_manual_nombre: true },
        });
        if (!seguimiento?.archivo_manual) throw new NotFoundException('No hay un acta escaneada cargada para esta programación');
        return { buffer: Buffer.from(seguimiento.archivo_manual), nombre: seguimiento.archivo_manual_nombre || `acta-${id}.pdf` };
    }

    async bulkReject(dto: BulkRejectSalidaDto, user: users) {
        const userType = await this.prisma.user_types.findUnique({ where: { id: user.user_type_id } });
        if (!['admin_subdireccion', 'superadmin'].includes(userType?.name || ''))
            throw new ForbiddenException('No autorizado para rechazar salidas');

        const salidas = await this.prisma.salidas.findMany({ where: { id: { in: dto.ids } }, include: { areas: true } });
        const results: { rechazadas: string[]; errores: { id: string; codigo: string; motivo: string }[] } = { rechazadas: [], errores: [] };
        const validIds: string[] = [];
        const subdireccionId = userType?.name === 'admin_subdireccion' ? await this.userContext.getUserSubdireccionId(user) : null;

        for (const salida of salidas) {
            const canReject = salida.estado === 'pendiente' || (salida.estado === 'aprobada' && userType?.name === 'superadmin');
            if (!canReject) { results.errores.push({ id: salida.id, codigo: salida.codigo, motivo: `Estado actual: ${salida.estado}` }); continue; }
            if (userType?.name === 'admin_subdireccion') {
                const userArea = subdireccionId ? { subdireccion_id: subdireccionId } : null;
                if (salida.areas.subdireccion_id !== userArea?.subdireccion_id) { results.errores.push({ id: salida.id, codigo: salida.codigo, motivo: 'No pertenece a su subdirección' }); continue; }
            }
            validIds.push(salida.id);
        }

        dto.ids.filter(id => !salidas.map(s => s.id).includes(id))
            .forEach(id => results.errores.push({ id, codigo: 'N/A', motivo: 'Salida no encontrada' }));

        if (validIds.length > 0) {
            await this.prisma.salidas.updateMany({
                where: { id: { in: validIds } },
                data: { estado: 'rechazada', fecha_aprobacion: new Date(), aprobador_id: user.id, observaciones: dto.motivo }
            });
            results.rechazadas = validIds;
        }

        return results;
    }


}
