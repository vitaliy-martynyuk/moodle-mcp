/** Subset of core_webservice_get_site_info used by the server. */
export interface SiteInfo {
  sitename: string;
  username: string;
  firstname: string;
  lastname: string;
  fullname: string;
  lang: string;
  userid: number;
  siteurl: string;
  userpictureurl?: string;
  functions: { name: string; version: string }[];
  release?: string;
  version?: string;
  usercanmanageownfiles?: boolean;
  userquota?: number;
  usermaxuploadfilesize?: number;
  timezone?: string;
}
