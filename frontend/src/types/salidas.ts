import type { AppModule } from './auth';

export interface CatalogoItem {
    id: string;
    name: string;
    area_id?: string;
}

export interface IpsCatalogoItem {
    id: string;
    type: string;
}

export interface AreaCatalogoItem extends CatalogoItem {
    subdireccion_id?: string;
    subdirecciones?: RelatedName;
}

export interface CatalogosResponse {
    municipios: CatalogoItem[];
    ips: IpsCatalogoItem[];
    ipsActores: CatalogoItem[];
    entidades: CatalogoItem[];
    eapb: CatalogoItem[];
    eapbActores: CatalogoItem[];
    organizaciones: CatalogoItem[];
    idsn: CatalogoItem[];
    areas: AreaCatalogoItem[];
    subdirecciones?: CatalogoItem[];
    lideres?: CatalogoItem[];
}

export interface EapbActorItem {
    eapb_id: string;
    actor_id?: string;
}

export interface EapbSelection {
    eapb: CatalogoItem;
    actor: CatalogoItem | null;
}

export interface SalidaEapbRecord {
    id: string;
    eapb_id: string;
    actor_id: string | null;
    eapb: CatalogoItem;
    actor: CatalogoItem | null;
}

export interface IpsActorItem {
    ips_id: string;
    actor_id?: string;
}

export interface IpsSelection {
    ips: IpsCatalogoItem;
    actor: CatalogoItem | null;
}

export interface SalidaIpsRecord {
    id: string;
    ips_id: string;
    actor_id: string | null;
    ips: IpsCatalogoItem;
    actor: CatalogoItem | null;
}

export interface RelatedName {
    id: string;
    name: string;
}

export interface SalidaArea {
    id?: string;
    name: string;
    subdirecciones?: RelatedName;
}

export interface SalidaRecord {
    id: string;
    codigo: string;
    tipo_salida: string;
    subtipo_salida: string;
    fecha_inicio: string;
    fecha_final: string;
    jornada: string;
    estado: string;
    tema: string;
    descripcion: string;
    transporte_medio?: string;
    transporte_responsables?: string;
    instituciones_convocadas?: number;
    municipios_convocados?: string;
    lugar_evento_id?: string;
    lugar_evento?: RelatedName;
    solicitante_id?: string;
    solicitante: {
        names: string;
        email: string;
    };
    area_id?: string;
    areas: SalidaArea;
    areas_participantes?: SalidaArea[];
    municipios: CatalogoItem[];
    salida_ips: SalidaIpsRecord[];
    entidades: CatalogoItem[];
    salida_eapb: SalidaEapbRecord[];
    organizaciones: CatalogoItem[];
    idsn: CatalogoItem[];
    aprobador?: {
        names: string;
        email: string;
    };
    observaciones_aprobacion?: string;
    motivo_rechazo?: string;

    seguimiento_capacitacion?: {
        id?: string;
        se_realizo: boolean;
        motivo_no_realizacion?: string | null;
        num_instituciones_asistieron?: number | null;
        num_total_asistentes?: number | null;
        evaluacion_satisfaccion?: number | null;
        observaciones?: string | null;
        archivo_manual_nombre?: string | null;
    } | null;

    seguimiento_ivc?: {
        id?: string;
        se_realizo: boolean;
        motivo_no_realizacion?: string | null;
        num_autocomisorio?: number | null;
        fecha_autocomisorio?: string | null;
        observaciones?: string | null;
        archivo_manual_nombre?: string | null;
    } | null;

    seguimiento_articulacion_iv?: {
        id?: string;
        se_realizo_vsp: boolean;
        motivo_no_realizacion?: string | null;
        observaciones?: string | null;
        archivo_manual_nombre?: string | null;
    } | null;

    seguimiento_acompanamiento?: {
        id?: string;
        se_programo: boolean;
        se_realizo: boolean;
        motivo_no_realizacion?: string | null;
        nombre_reunion?: string | null;
        fecha_reunion?: string | null;
        hora_inicial?: string | null;
        hora_final?: string | null;
        acta_numero?: string | null;
        institucion?: string | null;
        municipio?: string | null;
        lugar?: string | null;
        material_entregado?: string | null;
        asistentes?: any[] | null;
        orden_del_dia?: any[] | null;
        desarrollo?: string | null;
        conclusiones?: string | null;
        compromisos?: any[] | null;
        proxima_lugar?: string | null;
        proxima_fecha?: string | null;
        proxima_hora?: string | null;
        archivo_manual_nombre?: string | null;
    } | null;
}

export interface CreateSalidaPayload {
    codigo?: string;
    tipo_salida: string;
    subtipo_salida?: string;
    tema: string;
    descripcion?: string;
    fecha_inicio: string;
    fecha_final: string;
    jornada: string;
    municipios_ids?: string[];
    ips_actores?: IpsActorItem[];
    entidades_ids?: string[];
    eapb_actores?: EapbActorItem[];
    organizaciones_ids?: string[];
    idsn_ids?: string[];
    transporte_medio?: string;
    transporte_responsables?: string;
    instituciones_convocadas?: number;
    lugar_evento_id?: string;
    area_id?: string;
    solicitante_id?: string;
}

export interface EstadisticasData {
    estados: { name: string; count: number }[];
    topSolicitantes: { name: string; count: number }[];
    areas: { name: string; count: number }[];
    porTipo?: { name: string; count: number }[];
    porSubtipo?: { name: string; count: number }[];
    porSubdireccion?: { name: string; count: number }[];
    total: number;
    items?: SalidaRecord[];
}

export interface BulkActionResult {
    aprobadas?: string[];
    rechazadas?: string[];
    errores?: string[];
}

export interface DashboardModulePermission {
    id: string;
    can_view: boolean;
    modules: AppModule;
}
